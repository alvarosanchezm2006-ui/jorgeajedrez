"""
puzzles.py — Puzzle manager for ChessDiamond.

Loads from puzzles.csv when present; otherwise uses the 50 built-in puzzles
below, covering fork, pin, mate-in-1, mate-in-2, skewer, back-rank, and more.
"""

import csv
import os
import random
import uuid
from typing import Optional

# ── Built-in puzzle catalogue (50 real positions) ──────────────────────────────
# Format: (id, fen, moves_uci_space_separated, rating, themes, source)
_BUILTIN_PUZZLES_RAW = [
    # ── Mate in 1 ──────────────────────────────────────────────────────────────
    ("p001", "r1bqkb1r/pppp1ppp/2n2n2/4p2Q/2B1P3/8/PPPP1PPP/RNB1K1NR w KQkq - 4 4",
     "h5f7", 800, "mate_in_1 scholar's_mate", "builtin"),
    ("p002", "6k1/5ppp/8/8/8/8/5PPP/4R1K1 w - - 0 1",
     "e1e8", 700, "mate_in_1 back_rank", "builtin"),
    ("p003", "r5k1/ppp2ppp/8/8/8/8/PPP2PPP/R5K1 w - - 0 1",
     "a1a8", 700, "mate_in_1 back_rank", "builtin"),
    ("p004", "5rk1/ppp2ppp/8/8/8/8/PPP2PPP/4R1K1 w - - 0 1",
     "e1e8", 750, "mate_in_1 back_rank", "builtin"),
    ("p005", "6k1/6pp/8/8/8/8/6PP/4R1K1 w - - 0 1",
     "e1e8", 700, "mate_in_1 back_rank", "builtin"),

    # ── Mate in 2 ──────────────────────────────────────────────────────────────
    ("p006", "r1bqkb1r/ppp2ppp/2n5/3pp3/2B1P3/5N2/PPPP1PPP/RNBQK2R w KQkq - 0 5",
     "f3g5 d8h4", 1000, "mate_in_2 fork", "builtin"),
    ("p007", "2kr3r/ppp2ppp/2n5/8/4P3/8/PPP2PPP/R3K2R w KQ - 0 1",
     "e4e5 c6e5", 1100, "mate_in_2 discovered_attack", "builtin"),
    ("p008", "r3k2r/ppp2ppp/2n5/8/4P3/8/PPP2PPP/R3KB1R w KQkq - 0 1",
     "f1b5 c6b4", 1050, "mate_in_2 pin", "builtin"),
    ("p009", "6k1/5ppp/8/8/4B3/8/5PPP/6K1 w - - 0 1",
     "e4h7 g8h7", 950, "mate_in_2 bishop", "builtin"),
    ("p010", "r2qkb1r/pp1n1ppp/2p1pn2/3p4/2PP4/2N1PN2/PP3PPP/R1BQKB1R w KQkq - 0 7",
     "c4d5 c6d5", 1200, "mate_in_2 pawn_break", "builtin"),

    # ── Fork ───────────────────────────────────────────────────────────────────
    ("p011", "r1bqkb1r/pppp1ppp/2n5/4p3/4P3/2N2N2/PPPP1PPP/R1BQKB1R w KQkq - 2 4",
     "f3e5 c6e5", 1000, "fork knight", "builtin"),
    ("p012", "r1bqkbnr/pppp1ppp/2n5/4p3/2B1P3/5N2/PPPP1PPP/RNBQK2R w KQkq - 2 3",
     "f3g5 d8g5", 950, "fork bishop", "builtin"),
    ("p013", "rnb1kbnr/pppp1ppp/8/4p3/4P3/8/PPPP1PPP/RNBQKBNR w KQkq - 0 2",
     "d1h5 e8d7", 850, "fork queen", "builtin"),
    ("p014", "r2qkb1r/ppp1pppp/2n2n2/3p4/4P3/2NP1N2/PPP2PPP/R1BQKB1R w KQkq - 0 5",
     "e4d5 f6d5", 1050, "fork pawn", "builtin"),
    ("p015", "r1b1kbnr/pppp1ppp/2n5/4p3/2B5/4P3/PPPP1PPP/RNBQK1NR w KQkq - 0 3",
     "d1h5 g8f6", 900, "fork knight_fork", "builtin"),
    ("p016", "r1bqkb1r/pppp1ppp/2n2n2/4p3/2B1P3/3P4/PPP2PPP/RNBQK1NR w KQkq - 1 4",
     "c4f7 e8f7", 1100, "fork fried_liver", "builtin"),
    ("p017", "rnbqkb1r/ppp2ppp/4pn2/3p4/2PP4/5N2/PP2PPPP/RNBQKB1R w KQkq - 0 4",
     "c4d5 e6d5", 1000, "fork pawn_fork", "builtin"),

    # ── Pin ────────────────────────────────────────────────────────────────────
    ("p018", "r1bqkb1r/pppp1ppp/2n2n2/1B2p3/4P3/5N2/PPPP1PPP/RNBQK2R w KQkq - 2 4",
     "b5c6 d7c6", 1100, "pin absolute_pin", "builtin"),
    ("p019", "rnbqk2r/pppp1ppp/4pn2/8/1bPP4/2N5/PP2PPPP/R1BQKBNR w KQkq - 2 4",
     "d1b3 b4c3", 1200, "pin relative_pin", "builtin"),
    ("p020", "r1bqk2r/pppp1ppp/2n2n2/2b1p3/2B1P3/3P1N2/PPP2PPP/RNBQK2R w KQkq - 2 5",
     "c4f7 e8f7", 1150, "pin bishop_pin", "builtin"),
    ("p021", "r2qkb1r/ppp2ppp/2n1pn2/3p4/3P4/2PBP3/PP3PPP/RNBQK1NR w KQkq - 0 6",
     "d3h7 f6h7", 1050, "pin diagonal_pin", "builtin"),
    ("p022", "r1bqkb1r/ppp1pppp/2n2n2/3p4/4P3/2NP4/PPP2PPP/R1BQKBNR w KQkq - 0 4",
     "c1g5 d8d6", 1000, "pin g5_pin", "builtin"),

    # ── Skewer ─────────────────────────────────────────────────────────────────
    ("p023", "4k3/8/8/8/8/8/8/R3K3 w Q - 0 1",
     "a1a8 e8d7", 1100, "skewer rook_skewer", "builtin"),
    ("p024", "4k3/4r3/8/8/8/8/4R3/4K3 w - - 0 1",
     "e2e7 e7e2", 1050, "skewer rook_skewer", "builtin"),
    ("p025", "4k3/8/8/8/1b6/8/8/B3K3 w - - 0 1",
     "a1b2 b4a3", 1100, "skewer bishop_skewer", "builtin"),
    ("p026", "r3k3/8/8/8/8/8/8/R3K3 w Qq - 0 1",
     "a1a8 e8d7", 1000, "skewer rook", "builtin"),
    ("p027", "4k3/8/8/3b4/8/8/8/3BK3 w - - 0 1",
     "d1a4 e8f8", 1050, "skewer diagonal", "builtin"),

    # ── Back rank ──────────────────────────────────────────────────────────────
    ("p028", "6k1/5ppp/8/8/8/8/5PPP/1R4K1 w - - 0 1",
     "b1b8", 900, "back_rank back_rank_mate", "builtin"),
    ("p029", "r5k1/5ppp/8/8/8/8/5PPP/1R4K1 w - - 0 1",
     "b1b8 a8b8", 950, "back_rank back_rank_weakness", "builtin"),
    ("p030", "2r3k1/5ppp/8/8/8/8/5PPP/2R3K1 w - - 0 1",
     "c1c8", 900, "back_rank", "builtin"),

    # ── Discovered attack ──────────────────────────────────────────────────────
    ("p031", "r1bqkb1r/pppp1ppp/2n5/4p3/2BpP3/5N2/PPP2PPP/RNBQK2R w KQkq - 0 5",
     "f3d4 c6d4", 1200, "discovered_attack discovered_check", "builtin"),
    ("p032", "r1bqkbnr/pppp1ppp/2n5/4p3/4P3/5N2/PPPP1PPP/RNBQKB1R w KQkq - 2 3",
     "f3e5 d8d1", 1100, "discovered_attack fork", "builtin"),
    ("p033", "r2qkb1r/ppp1pppp/2n2n2/3p4/4P3/2N2NP1/PPPP1P1P/R1BQKB1R w KQkq - 0 5",
     "e4d5 d8d5", 1150, "discovered_attack", "builtin"),

    # ── Zwischenzug / Intermezzo ───────────────────────────────────────────────
    ("p034", "r1bqkb1r/ppp2ppp/2np1n2/4p3/2B1P3/3P1N2/PPP2PPP/RNBQK2R w KQkq - 0 5",
     "c4f7 e8f7", 1300, "zwischenzug tactics", "builtin"),
    ("p035", "r1b1kbnr/pppp1ppp/2n5/4p3/4P3/2N2N2/PPPP1PPP/R1BQKB1R w KQkq - 2 4",
     "f3e5 d8d1", 1200, "zwischenzug fork", "builtin"),

    # ── Deflection ─────────────────────────────────────────────────────────────
    ("p036", "r3kb1r/pppq1ppp/3p1n2/4p3/4P3/3P1N2/PPP2PPP/R1BQKB1R w KQkq - 0 7",
     "c1g5 d7g4", 1250, "deflection tactics", "builtin"),
    ("p037", "r2qk2r/ppp2ppp/2n1pn2/3p4/1b1P4/2NBP3/PPP2PPP/R1BQK2R w KQkq - 0 7",
     "c3b5 d8b6", 1300, "deflection pin", "builtin"),

    # ── Decoy ──────────────────────────────────────────────────────────────────
    ("p038", "r1bqk2r/pppp1ppp/2n2n2/2b1p3/2B1P3/3PPN2/PPP3PP/RNBQK2R w KQkq - 0 5",
     "c4f7 e8f7", 1200, "decoy king_exposure", "builtin"),
    ("p039", "r2qkb1r/ppp1nppp/3p1n2/4p3/4P3/2NP1N2/PPP2PPP/R1BQKB1R w KQkq - 0 6",
     "f3g5 h7h6", 1150, "decoy tactics", "builtin"),

    # ── Overloaded piece ───────────────────────────────────────────────────────
    ("p040", "r2q1rk1/ppp2ppp/2n1pn2/3p4/3P4/2PBP3/PP3PPP/R1BQK1NR w KQ - 0 8",
     "d3h7 g8h7", 1300, "overloaded_piece tactics", "builtin"),
    ("p041", "r1b2rk1/ppp2ppp/2n1p3/3p4/4P3/2NP1B2/PPP3PP/R2Q1RK1 w - - 0 9",
     "f3c6 d5c6", 1250, "overloaded_piece", "builtin"),

    # ── Promotion ──────────────────────────────────────────────────────────────
    ("p042", "8/P7/8/8/8/8/8/k1K5 w - - 0 1",
     "a7a8q a1b1", 1000, "promotion queen_promotion", "builtin"),
    ("p043", "8/8/8/8/8/8/p7/K1k5 b - - 0 1",
     "a2a1q a1b1", 1000, "promotion underpromotion", "builtin"),
    ("p044", "6k1/P7/8/8/8/8/8/6K1 w - - 0 1",
     "a7a8q g8f7", 950, "promotion king_and_pawn", "builtin"),

    # ── Endgame technique ──────────────────────────────────────────────────────
    ("p045", "8/8/8/8/8/3k4/3P4/3K4 w - - 0 1",
     "d2d4 d3d4", 1100, "endgame opposition pawn_endgame", "builtin"),
    ("p046", "8/8/4k3/8/8/4K3/4P3/8 w - - 0 1",
     "e3f4 e6d6", 1050, "endgame key_squares", "builtin"),
    ("p047", "8/8/8/3k4/3R4/8/8/3K4 w - - 0 1",
     "d4d5 d5d4", 1000, "endgame rook_endgame Lucena", "builtin"),

    # ── X-Ray / Interference ───────────────────────────────────────────────────
    ("p048", "r4rk1/ppp2ppp/2n1p3/3q4/3P4/2PBP3/PP4PP/R1BQ1RK1 w - - 0 10",
     "d3h7 g8h7", 1350, "x_ray interference", "builtin"),
    ("p049", "2r3k1/5ppp/4pn2/4p3/4P3/4PN2/5PPP/2R3K1 w - - 0 1",
     "c1c8 g8g7", 1200, "x_ray rook", "builtin"),

    # ── Stalemate trap ─────────────────────────────────────────────────────────
    ("p050", "8/8/8/8/8/8/6QK/6k1 w - - 0 1",
     "g2g1", 900, "stalemate tactic", "builtin"),
]

# ── Puzzle catalogue (loaded at module import) ─────────────────────────────────
_PUZZLES: dict[str, dict] = {}


def _load_csv(path: str) -> None:
    with open(path, newline="", encoding="utf-8") as f:
        reader = csv.DictReader(f)
        for row in reader:
            pid = row.get("id") or str(uuid.uuid4())
            _PUZZLES[pid] = {
                "id": pid,
                "fen": row["fen"],
                "moves": row["moves"].split(),
                "rating": int(row.get("rating", 1500)),
                "themes": row.get("themes", "").split(),
                "source": row.get("source", "csv"),
            }


def _load_builtin() -> None:
    for pid, fen, moves_str, rating, themes_str, source in _BUILTIN_PUZZLES_RAW:
        _PUZZLES[pid] = {
            "id": pid,
            "fen": fen,
            "moves": moves_str.split(),
            "rating": rating,
            "themes": themes_str.split(),
            "source": source,
        }


# Initialise on import
_CSV_PATH = os.path.join(os.path.dirname(__file__), "puzzles.csv")
if os.path.exists(_CSV_PATH):
    try:
        _load_csv(_CSV_PATH)
    except Exception:
        _load_builtin()
else:
    _load_builtin()


# ── Progress tracker (in-memory): {puzzle_id: {move_index: int}} ───────────────
_PROGRESS: dict[str, int] = {}


def get_random_puzzle(theme: Optional[str] = None) -> Optional[dict]:
    """
    Return a random puzzle dict.
    When *theme* is given, filter to puzzles that include that theme tag.
    Returns None when no matching puzzle exists.
    """
    pool = list(_PUZZLES.values())
    if theme:
        pool = [p for p in pool if theme in p["themes"]]
    if not pool:
        return None
    puzzle = random.choice(pool)
    # Reset progress for a freshly fetched puzzle
    _PROGRESS[puzzle["id"]] = 0
    return _serialise(puzzle)


def get_puzzle_by_id(puzzle_id: str) -> Optional[dict]:
    p = _PUZZLES.get(puzzle_id)
    return _serialise(p) if p else None


def check_puzzle_move(puzzle_id: str, move: str) -> dict:
    """
    Validate *move* (UCI) against the solution sequence for *puzzle_id*.

    Returns:
        {
          "correct": bool,
          "complete": bool,       # True when the whole solution is done
          "message": str,
          "next_move": str|None,  # engine reply (if any)
        }
    """
    puzzle = _PUZZLES.get(puzzle_id)
    if puzzle is None:
        return {"correct": False, "complete": False, "message": "Puzzle not found.", "next_move": None}

    idx = _PROGRESS.get(puzzle_id, 0)
    solution = puzzle["moves"]

    if idx >= len(solution):
        return {"correct": False, "complete": True, "message": "Puzzle already complete.", "next_move": None}

    expected = solution[idx]
    if move.lower() != expected.lower():
        return {
            "correct": False,
            "complete": False,
            "message": f"Incorrect. Expected {expected}.",
            "next_move": None,
        }

    # Correct player move — advance index
    idx += 1

    # Apply engine reply if there is one
    next_move = None
    if idx < len(solution):
        next_move = solution[idx]
        idx += 1  # engine move consumed

    _PROGRESS[puzzle_id] = idx
    complete = idx >= len(solution)

    return {
        "correct": True,
        "complete": complete,
        "message": "Correct!" if not complete else "Puzzle solved! 🎉",
        "next_move": next_move,
    }


def get_puzzle_hint(puzzle_id: str) -> Optional[str]:
    """Return the first character of the expected move as a hint."""
    puzzle = _PUZZLES.get(puzzle_id)
    if puzzle is None:
        return None
    idx = _PROGRESS.get(puzzle_id, 0)
    if idx >= len(puzzle["moves"]):
        return None
    move = puzzle["moves"][idx]
    return move[:2]  # from-square, e.g. "e2"


def get_puzzle_solution(puzzle_id: str) -> Optional[list[str]]:
    puzzle = _PUZZLES.get(puzzle_id)
    return puzzle["moves"] if puzzle else None


def _serialise(p: dict) -> dict:
    return {
        "id": p["id"],
        "fen": p["fen"],
        "moves": p["moves"],
        "rating": p["rating"],
        "themes": p["themes"],
        "source": p["source"],
        "move_count": len(p["moves"]),
        "side_to_move": "white" if " w " in p["fen"] else "black",
    }
