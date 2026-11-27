"""
database.py — SQLite database setup for ChessDiamond backend.
Uses stdlib sqlite3; no external ORM required.
"""

import sqlite3
import os
from datetime import datetime

DB_PATH = "/tmp/chess_diamond.db" if os.environ.get("VERCEL") else os.path.join(os.path.dirname(__file__), "chess_diamond.db")


def get_db() -> sqlite3.Connection:
    """Return a SQLite connection with row_factory set to sqlite3.Row."""
    conn = sqlite3.connect(DB_PATH)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA journal_mode=WAL")
    conn.execute("PRAGMA foreign_keys=ON")
    return conn


def init_db() -> None:
    """Create all tables if they do not already exist."""
    conn = get_db()
    try:
        cursor = conn.cursor()

        # ── users ──────────────────────────────────────────────────────────────
        cursor.execute("""
            CREATE TABLE IF NOT EXISTS users (
                id          INTEGER PRIMARY KEY AUTOINCREMENT,
                username    TEXT    NOT NULL UNIQUE,
                email       TEXT    NOT NULL UNIQUE,
                password_hash TEXT  NOT NULL,
                elo         INTEGER NOT NULL DEFAULT 1200,
                created_at  TEXT    NOT NULL DEFAULT (datetime('now'))
            )
        """)

        # ── games ──────────────────────────────────────────────────────────────
        cursor.execute("""
            CREATE TABLE IF NOT EXISTS games (
                id           TEXT    PRIMARY KEY,
                white_id     INTEGER REFERENCES users(id),
                black_id     INTEGER REFERENCES users(id),
                pgn          TEXT    NOT NULL DEFAULT '',
                fen          TEXT    NOT NULL DEFAULT 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1',
                status       TEXT    NOT NULL DEFAULT 'waiting',
                time_control TEXT    NOT NULL DEFAULT '10+0',
                created_at   TEXT    NOT NULL DEFAULT (datetime('now')),
                finished_at  TEXT,
                result       TEXT
            )
        """)

        # ── puzzles ────────────────────────────────────────────────────────────
        cursor.execute("""
            CREATE TABLE IF NOT EXISTS puzzles (
                id      TEXT    PRIMARY KEY,
                fen     TEXT    NOT NULL,
                moves   TEXT    NOT NULL,
                rating  INTEGER NOT NULL DEFAULT 1500,
                themes  TEXT    NOT NULL DEFAULT '',
                source  TEXT    NOT NULL DEFAULT 'builtin'
            )
        """)

        conn.commit()
    finally:
        conn.close()


def get_user_by_username(username: str) -> dict | None:
    conn = get_db()
    try:
        row = conn.execute(
            "SELECT * FROM users WHERE username = ?", (username,)
        ).fetchone()
        return dict(row) if row else None
    finally:
        conn.close()


def get_user_by_id(user_id: int) -> dict | None:
    conn = get_db()
    try:
        row = conn.execute(
            "SELECT * FROM users WHERE id = ?", (user_id,)
        ).fetchone()
        return dict(row) if row else None
    finally:
        conn.close()


def create_user(username: str, email: str, password_hash: str) -> dict:
    conn = get_db()
    try:
        cursor = conn.execute(
            "INSERT INTO users (username, email, password_hash) VALUES (?, ?, ?)",
            (username, email, password_hash),
        )
        conn.commit()
        user_id = cursor.lastrowid
        return get_user_by_id(user_id)  # type: ignore[return-value]
    finally:
        conn.close()


def create_game_record(
    game_id: str,
    white_id: int | None,
    black_id: int | None,
    time_control: str,
) -> None:
    conn = get_db()
    try:
        conn.execute(
            """INSERT INTO games (id, white_id, black_id, time_control)
               VALUES (?, ?, ?, ?)""",
            (game_id, white_id, black_id, time_control),
        )
        conn.commit()
    finally:
        conn.close()


def update_game_record(
    game_id: str,
    fen: str,
    pgn: str,
    status: str,
    result: str | None = None,
) -> None:
    conn = get_db()
    try:
        finished_at = datetime.utcnow().isoformat() if status == "finished" else None
        conn.execute(
            """UPDATE games
               SET fen = ?, pgn = ?, status = ?, result = ?, finished_at = ?
               WHERE id = ?""",
            (fen, pgn, status, result, finished_at, game_id),
        )
        conn.commit()
    finally:
        conn.close()


def get_game_record(game_id: str) -> dict | None:
    conn = get_db()
    try:
        row = conn.execute(
            "SELECT * FROM games WHERE id = ?", (game_id,)
        ).fetchone()
        return dict(row) if row else None
    finally:
        conn.close()
