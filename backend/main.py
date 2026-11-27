"""
main.py — FastAPI application for JorgeAjedrez (Chess.com clone).
Run with: uvicorn main:app --reload --port 8000
Vercel: configured via vercel.json
"""

import json
import os
import uuid
import urllib.request
from contextlib import asynccontextmanager
from typing import Optional

import aiofiles
from fastapi import (
    FastAPI,
    HTTPException,
    WebSocket,
    WebSocketDisconnect,
    Cookie,
    Response,
    Query,
)
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, EmailStr

from auth import (
    create_session,
    get_current_user,
    hash_password,
    invalidate_session,
    verify_password,
)
from database import (
    create_game_record,
    create_user,
    get_db,
    get_game_record,
    get_user_by_username,
    init_db,
    update_game_record,
)
from game_engine import ACTIVE_GAMES, GameSession, get_or_create_game, remove_game
from puzzles import (
    check_puzzle_move,
    get_puzzle_by_id,
    get_puzzle_hint,
    get_puzzle_solution,
    get_random_puzzle,
)

# ── Paths ──────────────────────────────────────────────────────────────────────
BASE_DIR = os.path.dirname(os.path.abspath(__file__))
FRONTEND_DIR = os.path.join(BASE_DIR, "..", "frontend")

# ── WebSocket connection registry ──────────────────────────────────────────────
# Maps game_id → {color: WebSocket}
WS_CONNECTIONS: dict[str, dict[str, WebSocket]] = {}


# ── Lifespan ───────────────────────────────────────────────────────────────────
@asynccontextmanager
async def lifespan(app: FastAPI):
    init_db()
    yield


# ── App ────────────────────────────────────────────────────────────────────────
app = FastAPI(
    title="ChessDiamond API",
    version="1.0.0",
    description="Backend API for the ChessDiamond chess platform.",
    lifespan=lifespan,
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

# Static files — only mount if the frontend directory exists
if os.path.isdir(FRONTEND_DIR):
    app.mount("/static", StaticFiles(directory=FRONTEND_DIR), name="frontend")


# ── Pydantic models ────────────────────────────────────────────────────────────

class RegisterRequest(BaseModel):
    username: str
    email: str
    password: str


class LoginRequest(BaseModel):
    username: str
    password: str


class CreateGameRequest(BaseModel):
    time_control: str = "10+0"
    color: str = "white"
    opponent_id: Optional[int] = None


class MakeMoveRequest(BaseModel):
    move: str           # UCI notation, e.g. "e2e4"
    session_token: Optional[str] = None


class CheckPuzzleMoveRequest(BaseModel):
    move: str


class GoogleAuthRequest(BaseModel):
    credential: str  # Google JWT credential token


# ── Google OAuth helper ────────────────────────────────────────────────────────

def verify_google_token(credential: str) -> Optional[dict]:
    """Verify Google Identity Services JWT and return payload."""
    try:
        # Decode JWT payload (middle segment, base64)
        import base64
        parts = credential.split(".")
        if len(parts) != 3:
            return None
        # Add padding
        payload_b64 = parts[1] + "=="
        payload_bytes = base64.urlsafe_b64decode(payload_b64)
        payload = json.loads(payload_bytes)
        # Basic validation: check iss and aud
        google_client_id = os.environ.get("GOOGLE_CLIENT_ID", "")
        if payload.get("iss") not in ("accounts.google.com", "https://accounts.google.com"):
            return None
        if google_client_id and payload.get("aud") != google_client_id:
            return None
        return payload
    except Exception:
        return None


# ── Root ───────────────────────────────────────────────────────────────────────

@app.get("/", include_in_schema=False)
async def serve_index():
    index_path = os.path.join(FRONTEND_DIR, "index.html")
    if os.path.isfile(index_path):
        return FileResponse(index_path)
    return JSONResponse({"message": "ChessDiamond API is running. Frontend not found."})


@app.get("/game", include_in_schema=False)
@app.get("/game.html", include_in_schema=False)
async def serve_game():
    path = os.path.join(FRONTEND_DIR, "game.html")
    if os.path.isfile(path):
        return FileResponse(path)
    raise HTTPException(404, "game.html not found")


@app.get("/puzzles", include_in_schema=False)
@app.get("/puzzles.html", include_in_schema=False)
async def serve_puzzles_page():
    path = os.path.join(FRONTEND_DIR, "puzzles.html")
    if os.path.isfile(path):
        return FileResponse(path)
    raise HTTPException(404, "puzzles.html not found")


# ── User endpoints ─────────────────────────────────────────────────────────────

@app.post("/api/users/register")
async def register(req: RegisterRequest, response: Response):
    if get_user_by_username(req.username):
        raise HTTPException(409, "Username already taken.")
    if len(req.password) < 6:
        raise HTTPException(400, "Password must be at least 6 characters.")

    # Check email uniqueness
    conn = get_db()
    try:
        row = conn.execute("SELECT id FROM users WHERE email = ?", (req.email,)).fetchone()
        if row:
            raise HTTPException(409, "Email already registered.")
    finally:
        conn.close()

    pw_hash = hash_password(req.password)
    user = create_user(req.username, req.email, pw_hash)
    token = create_session(user)
    response.set_cookie("session", token, httponly=True, samesite="lax")
    return {
        "message": "Registered successfully.",
        "user": {"id": user["id"], "username": user["username"], "elo": user["elo"]},
        "session_token": token,
    }


@app.post("/api/users/login")
async def login(req: LoginRequest, response: Response):
    user = get_user_by_username(req.username)
    if not user or not verify_password(req.password, user["password_hash"]):
        raise HTTPException(401, "Invalid username or password.")
    token = create_session(user)
    response.set_cookie("session", token, httponly=True, samesite="lax")
    return {
        "message": "Logged in.",
        "user": {"id": user["id"], "username": user["username"], "elo": user["elo"]},
        "session_token": token,
    }


@app.post("/api/users/google-login")
async def google_login(req: GoogleAuthRequest, response: Response):
    """Authenticate with Google Identity Services JWT credential."""
    payload = verify_google_token(req.credential)
    if not payload:
        raise HTTPException(401, "Invalid Google credential.")

    google_id = payload.get("sub")
    email = payload.get("email", "")
    name = payload.get("name", email.split("@")[0])
    picture = payload.get("picture", "")

    # Find or create user by email
    conn = get_db()
    try:
        row = conn.execute("SELECT * FROM users WHERE email = ?", (email,)).fetchone()
        if row:
            user = dict(row)
        else:
            # Auto-register Google user (no password)
            safe_username = name.replace(" ", "_")[:30] + "_" + google_id[-4:]
            pw_hash = hash_password(str(uuid.uuid4()))  # random password
            user = create_user(safe_username, email, pw_hash)
    finally:
        conn.close()

    token = create_session(user)
    response.set_cookie("session", token, httponly=True, samesite="lax")
    return {
        "message": "Logged in with Google.",
        "user": {
            "id": user["id"],
            "username": user.get("username", name),
            "elo": user.get("elo", 1200),
            "picture": picture,
            "name": name,
        },
        "session_token": token,
    }


@app.post("/api/users/logout")
async def logout(response: Response, session: Optional[str] = Cookie(None)):
    if session:
        invalidate_session(session)
    response.delete_cookie("session")
    return {"message": "Logged out."}


@app.get("/api/users/me")
async def me(session: Optional[str] = Cookie(None)):
    user = get_current_user(session)
    if not user:
        raise HTTPException(401, "Not authenticated.")
    return user


# ── Game endpoints ─────────────────────────────────────────────────────────────

@app.post("/api/games")
async def create_game(
    req: CreateGameRequest,
    session: Optional[str] = Cookie(None),
):
    user = get_current_user(session)
    game_id = str(uuid.uuid4())[:8]

    white_id = None
    black_id = None
    if user:
        if req.color == "white":
            white_id = user["id"]
        else:
            black_id = user["id"]

    create_game_record(game_id, white_id, black_id, req.time_control)
    session_obj = get_or_create_game(game_id, req.time_control)

    if user:
        session_obj.set_player(req.color, user["username"])

    return {
        "game_id": game_id,
        "time_control": req.time_control,
        "color": req.color,
        "state": session_obj.get_state(),
    }


@app.get("/api/games/{game_id}")
async def get_game(game_id: str):
    # Try in-memory first
    if game_id in ACTIVE_GAMES:
        return ACTIVE_GAMES[game_id].get_state()

    # Fall back to DB
    record = get_game_record(game_id)
    if not record:
        raise HTTPException(404, "Game not found.")

    # Reconstruct from FEN if the game is finished
    session = get_or_create_game(game_id)
    return session.get_state()


@app.post("/api/games/{game_id}/move")
async def make_move(game_id: str, req: MakeMoveRequest):
    session_obj = ACTIVE_GAMES.get(game_id)
    if not session_obj:
        raise HTTPException(404, "Game not found or not active.")

    try:
        result = session_obj.make_move(req.move)
    except ValueError as exc:
        raise HTTPException(400, str(exc))

    # Persist to DB
    status = "finished" if result["is_game_over"] else "active"
    game_result = None
    if result["outcome"]:
        game_result = result["outcome"]["result"]
    update_game_record(game_id, result["fen"], session_obj.get_pgn(), status, game_result)

    # Broadcast to WebSocket clients
    await _broadcast(game_id, {
        "type": "move",
        **result,
    })

    if result["is_game_over"]:
        remove_game(game_id)

    return result


@app.get("/api/games/{game_id}/legal-moves")
async def legal_moves(game_id: str):
    session_obj = ACTIVE_GAMES.get(game_id)
    if not session_obj:
        raise HTTPException(404, "Game not active.")
    return {"legal_moves": session_obj.get_legal_moves()}


@app.post("/api/games/{game_id}/resign")
async def resign(game_id: str, session: Optional[str] = Cookie(None)):
    session_obj = ACTIVE_GAMES.get(game_id)
    if not session_obj:
        raise HTTPException(404, "Game not active.")
    update_game_record(game_id, session_obj.get_fen(), session_obj.get_pgn(), "finished", "*")
    await _broadcast(game_id, {"type": "resigned"})
    remove_game(game_id)
    return {"message": "Game resigned."}


@app.get("/api/games/{game_id}/analysis")
async def analyze_game(game_id: str, depth: int = Query(15, ge=1, le=30)):
    session_obj = ACTIVE_GAMES.get(game_id)
    if not session_obj:
        raise HTTPException(404, "Game not active.")
    result = GameSession.analyze_position(session_obj.get_fen(), depth)
    if result is None:
        return {"available": False, "message": "Stockfish not installed on this server."}
    return {"available": True, **result}


@app.post("/api/analyze")
async def analyze_fen(fen: str = Query(...), depth: int = Query(15)):
    result = GameSession.analyze_position(fen, depth)
    if result is None:
        return {"available": False, "message": "Stockfish not installed."}
    return {"available": True, **result}


# ── Puzzle endpoints ───────────────────────────────────────────────────────────

@app.get("/api/puzzles/random")
async def random_puzzle(theme: Optional[str] = Query(None)):
    puzzle = get_random_puzzle(theme)
    if not puzzle:
        raise HTTPException(404, "No puzzle found for that theme.")
    return puzzle


@app.get("/api/puzzles/{puzzle_id}")
async def get_puzzle(puzzle_id: str):
    puzzle = get_puzzle_by_id(puzzle_id)
    if not puzzle:
        raise HTTPException(404, "Puzzle not found.")
    return puzzle


@app.post("/api/puzzles/{puzzle_id}/move")
async def puzzle_move(puzzle_id: str, req: CheckPuzzleMoveRequest):
    result = check_puzzle_move(puzzle_id, req.move)
    return result


@app.get("/api/puzzles/{puzzle_id}/hint")
async def puzzle_hint(puzzle_id: str):
    hint = get_puzzle_hint(puzzle_id)
    if hint is None:
        raise HTTPException(404, "Puzzle not found or already complete.")
    return {"hint": hint}


@app.get("/api/puzzles/{puzzle_id}/solution")
async def puzzle_solution(puzzle_id: str):
    solution = get_puzzle_solution(puzzle_id)
    if solution is None:
        raise HTTPException(404, "Puzzle not found.")
    return {"solution": solution}


# ── WebSocket ──────────────────────────────────────────────────────────────────

@app.websocket("/ws/{game_id}/{player_color}")
async def websocket_endpoint(websocket: WebSocket, game_id: str, player_color: str):
    if player_color not in ("white", "black", "spectator"):
        await websocket.close(code=1008)
        return

    await websocket.accept()

    # Register connection
    if game_id not in WS_CONNECTIONS:
        WS_CONNECTIONS[game_id] = {}
    WS_CONNECTIONS[game_id][player_color] = websocket

    # Send current state on connect
    session_obj = get_or_create_game(game_id)
    try:
        await websocket.send_json({
            "type": "connected",
            "player_color": player_color,
            "state": session_obj.get_state(),
        })
    except Exception:
        pass

    try:
        while True:
            raw = await websocket.receive_text()
            try:
                data = json.loads(raw)
            except json.JSONDecodeError:
                await websocket.send_json({"type": "error", "message": "Invalid JSON."})
                continue

            msg_type = data.get("type")

            # ── make a move via WebSocket ──────────────────────────────────────
            if msg_type == "move":
                uci_move = data.get("move", "")
                try:
                    result = session_obj.make_move(uci_move)
                    status = "finished" if result["is_game_over"] else "active"
                    game_result = result["outcome"]["result"] if result["outcome"] else None
                    update_game_record(
                        game_id, result["fen"], session_obj.get_pgn(), status, game_result
                    )
                    await _broadcast(game_id, {"type": "move", **result})
                    if result["is_game_over"]:
                        remove_game(game_id)
                except ValueError as exc:
                    await websocket.send_json({"type": "error", "message": str(exc)})

            # ── offer / accept draw ────────────────────────────────────────────
            elif msg_type == "draw_offer":
                await _broadcast(game_id, {"type": "draw_offer", "from": player_color})

            elif msg_type == "draw_accept":
                update_game_record(
                    game_id, session_obj.get_fen(), session_obj.get_pgn(), "finished", "1/2-1/2"
                )
                await _broadcast(game_id, {"type": "draw", "result": "1/2-1/2"})
                remove_game(game_id)

            # ── resign ────────────────────────────────────────────────────────
            elif msg_type == "resign":
                update_game_record(
                    game_id, session_obj.get_fen(), session_obj.get_pgn(), "finished", "*"
                )
                await _broadcast(game_id, {"type": "resigned", "player": player_color})
                remove_game(game_id)

            # ── chat ──────────────────────────────────────────────────────────
            elif msg_type == "chat":
                text = str(data.get("text", ""))[:300]
                await _broadcast(game_id, {
                    "type": "chat",
                    "from": player_color,
                    "text": text,
                })

            # ── ping ──────────────────────────────────────────────────────────
            elif msg_type == "ping":
                await websocket.send_json({"type": "pong"})

            else:
                await websocket.send_json({"type": "error", "message": f"Unknown type: {msg_type}"})

    except WebSocketDisconnect:
        _ws_cleanup(game_id, player_color)
        await _broadcast(game_id, {"type": "player_disconnected", "player": player_color})
    except Exception as exc:
        _ws_cleanup(game_id, player_color)
        try:
            await websocket.close()
        except Exception:
            pass


async def _broadcast(game_id: str, payload: dict) -> None:
    """Send *payload* as JSON to all connected sockets for *game_id*."""
    connections = WS_CONNECTIONS.get(game_id, {})
    dead: list[str] = []
    for color, ws in connections.items():
        try:
            await ws.send_json(payload)
        except Exception:
            dead.append(color)
    for color in dead:
        _ws_cleanup(game_id, color)


def _ws_cleanup(game_id: str, color: str) -> None:
    if game_id in WS_CONNECTIONS:
        WS_CONNECTIONS[game_id].pop(color, None)
        if not WS_CONNECTIONS[game_id]:
            del WS_CONNECTIONS[game_id]


# ── Health check ───────────────────────────────────────────────────────────────

@app.get("/api/health")
async def health():
    return {
        "status": "ok",
        "active_games": len(ACTIVE_GAMES),
        "ws_connections": sum(len(v) for v in WS_CONNECTIONS.values()),
    }
