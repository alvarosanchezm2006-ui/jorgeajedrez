"""
auth.py — Session-based authentication for ChessDiamond.
No JWT: tokens are UUIDs stored in an in-memory dict.
"""

import hashlib
import uuid
from typing import Optional

# In-memory session store: {session_token: user_dict}
SESSIONS: dict[str, dict] = {}


def hash_password(password: str) -> str:
    """Return a hex-encoded SHA-256 hash of the password."""
    return hashlib.sha256(password.encode("utf-8")).hexdigest()


def verify_password(password: str, hashed: str) -> bool:
    """Return True when hash_password(password) matches hashed."""
    return hash_password(password) == hashed


def create_session(user: dict) -> str:
    """
    Create a new session for *user* (a dict with at least 'id', 'username').
    Returns the session token string.
    """
    token = str(uuid.uuid4())
    SESSIONS[token] = {
        "id": user["id"],
        "username": user["username"],
        "email": user.get("email", ""),
        "elo": user.get("elo", 1200),
    }
    return token


def get_current_user(session_token: Optional[str]) -> Optional[dict]:
    """
    Look up a session token and return the associated user dict, or None.
    Accepts None so callers can pass request.cookies.get('session') directly.
    """
    if not session_token:
        return None
    return SESSIONS.get(session_token)


def invalidate_session(session_token: str) -> None:
    """Remove a session (logout)."""
    SESSIONS.pop(session_token, None)
