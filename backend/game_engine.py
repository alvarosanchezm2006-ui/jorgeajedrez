"""
game_engine.py — Chess logic for ChessDiamond, powered by python-chess.
"""

import io
import subprocess
import shutil
from typing import Optional

import chess
import chess.pgn

# ── In-memory active game store ────────────────────────────────────────────────
# Maps game_id (str) → GameSession
ACTIVE_GAMES: dict[str, "GameSession"] = {}


class GameSession:
    """
    Wraps a python-chess Board and maintains move history / metadata.
    All chess logic goes through python-chess — nothing is hand-rolled.
    """

    def __init__(self, game_id: str, time_control: str = "10+0") -> None:
        self.game_id = game_id
        self.time_control = time_control
        self.board = chess.Board()
        self.move_history: list[str] = []  # UCI strings
        self.game_node = chess.pgn.Game()
        self.game_node.headers["Event"] = "ChessDiamond Game"
        self.game_node.headers["White"] = "?"
        self.game_node.headers["Black"] = "?"
        self._current_node = self.game_node

    # ── Core API ───────────────────────────────────────────────────────────────

    def validate_move(self, uci_move: str) -> bool:
        """Return True if *uci_move* is legal in the current position."""
        try:
            move = chess.Move.from_uci(uci_move)
            return move in self.board.legal_moves
        except (ValueError, chess.InvalidMoveError):
            return False

    def make_move(self, uci_move: str) -> dict:
        """
        Apply *uci_move* to the board.
        Returns a result dict with updated state.
        Raises ValueError when the move is illegal.
        """
        if not self.validate_move(uci_move):
            raise ValueError(f"Illegal move: {uci_move}")

        move = chess.Move.from_uci(uci_move)
        san = self.board.san(move)
        self.board.push(move)
        self.move_history.append(uci_move)
        self._current_node = self._current_node.add_variation(move)

        return {
            "uci": uci_move,
            "san": san,
            "fen": self.get_fen(),
            "legal_moves": self.get_legal_moves(),
            "is_game_over": self.is_game_over(),
            "outcome": self._outcome(),
            "turn": "white" if self.board.turn == chess.WHITE else "black",
            "in_check": self.board.is_check(),
        }

    def get_legal_moves(self) -> list[str]:
        """Return all legal moves in UCI notation for the current position."""
        return [m.uci() for m in self.board.legal_moves]

    def is_game_over(self) -> bool:
        return self.board.is_game_over()

    def get_fen(self) -> str:
        return self.board.fen()

    def get_pgn(self) -> str:
        exporter = chess.pgn.StringExporter(headers=True, variations=False, comments=False)
        return self.game_node.accept(exporter)

    def _outcome(self) -> Optional[dict]:
        """Return outcome dict when the game is over, else None."""
        outcome = self.board.outcome()
        if outcome is None:
            return None
        winner_map = {chess.WHITE: "white", chess.BLACK: "black", None: None}
        termination_map = {
            chess.Termination.CHECKMATE: "checkmate",
            chess.Termination.STALEMATE: "stalemate",
            chess.Termination.INSUFFICIENT_MATERIAL: "insufficient_material",
            chess.Termination.SEVENTYFIVE_MOVES: "75_move_rule",
            chess.Termination.FIVEFOLD_REPETITION: "fivefold_repetition",
            chess.Termination.FIFTY_MOVES: "50_move_rule",
            chess.Termination.THREEFOLD_REPETITION: "threefold_repetition",
            chess.Termination.VARIANT_WIN: "variant",
            chess.Termination.VARIANT_LOSS: "variant",
            chess.Termination.VARIANT_DRAW: "variant",
        }
        return {
            "winner": winner_map.get(outcome.winner),
            "termination": termination_map.get(outcome.termination, "unknown"),
            "result": outcome.result(),
        }

    def get_state(self) -> dict:
        """Return a full serialisable state snapshot."""
        return {
            "game_id": self.game_id,
            "fen": self.get_fen(),
            "pgn": self.get_pgn(),
            "legal_moves": self.get_legal_moves(),
            "move_history": self.move_history,
            "is_game_over": self.is_game_over(),
            "outcome": self._outcome(),
            "turn": "white" if self.board.turn == chess.WHITE else "black",
            "in_check": self.board.is_check(),
            "time_control": self.time_control,
        }

    def set_player(self, color: str, name: str) -> None:
        key = "White" if color == "white" else "Black"
        self.game_node.headers[key] = name

    # ── Stockfish analysis ─────────────────────────────────────────────────────

    @staticmethod
    def analyze_position(fen: str, depth: int = 15) -> Optional[dict]:
        """
        Run Stockfish on *fen* to *depth* plies.
        Returns a dict with 'score' (centipawns or mate), 'best_move' (UCI),
        and 'pv' (principal variation as a list of UCI moves).
        Returns None when Stockfish is not installed.
        """
        stockfish_path = shutil.which("stockfish")
        if stockfish_path is None:
            return None

        try:
            proc = subprocess.Popen(
                [stockfish_path],
                stdin=subprocess.PIPE,
                stdout=subprocess.PIPE,
                stderr=subprocess.DEVNULL,
                text=True,
            )

            commands = "\n".join([
                "uci",
                "isready",
                f"position fen {fen}",
                f"go depth {depth}",
            ]) + "\n"

            stdout, _ = proc.communicate(input=commands, timeout=10)
            proc.kill()

            best_move = None
            score_cp = None
            score_mate = None
            pv: list[str] = []

            for line in stdout.splitlines():
                if line.startswith("bestmove"):
                    parts = line.split()
                    if len(parts) >= 2 and parts[1] != "(none)":
                        best_move = parts[1]
                elif line.startswith("info") and f"depth {depth}" in line:
                    tokens = line.split()
                    if "score" in tokens:
                        idx = tokens.index("score")
                        if tokens[idx + 1] == "cp":
                            score_cp = int(tokens[idx + 2])
                        elif tokens[idx + 1] == "mate":
                            score_mate = int(tokens[idx + 2])
                    if "pv" in tokens:
                        pv = tokens[tokens.index("pv") + 1:]

            return {
                "best_move": best_move,
                "score_cp": score_cp,
                "score_mate": score_mate,
                "pv": pv,
                "depth": depth,
            }
        except Exception:
            return None


# ── Convenience helpers ────────────────────────────────────────────────────────

def get_or_create_game(game_id: str, time_control: str = "10+0") -> GameSession:
    if game_id not in ACTIVE_GAMES:
        ACTIVE_GAMES[game_id] = GameSession(game_id, time_control)
    return ACTIVE_GAMES[game_id]


def remove_game(game_id: str) -> None:
    ACTIVE_GAMES.pop(game_id, None)
