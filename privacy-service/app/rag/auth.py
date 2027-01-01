import os
import secrets
from pathlib import Path

from dotenv import dotenv_values
from fastapi import Header, HTTPException


PROJECT_ROOT = Path(__file__).resolve().parents[3]
SECRET_ENV_KEY = "RAG_REVIEW_API_KEY"


def _load_rag_review_key() -> str | None:
    """Load the dedicated RAG reviewer key without exposing its value."""
    key = os.getenv(SECRET_ENV_KEY)

    if not key:
        env_file = PROJECT_ROOT / ".env"
        if env_file.exists():
            key = dotenv_values(env_file).get(SECRET_ENV_KEY)

    return key.strip() if isinstance(key, str) and key.strip() else None


def validate_rag_review_key(candidate: str | None) -> bool:
    """Constant-time comparison of the supplied and configured keys."""
    expected = _load_rag_review_key()

    if not expected or not candidate:
        return False

    return secrets.compare_digest(expected, candidate)


def require_rag_reviewer(
    x_rag_review_key: str | None = Header(
        default=None,
        alias="X-RAG-Review-Key",
    ),
) -> None:
    """FastAPI dependency protecting RAG reviewer endpoints."""
    if not _load_rag_review_key():
        raise HTTPException(
            status_code=503,
            detail="RAG reviewer authentication is not configured.",
        )

    if not validate_rag_review_key(x_rag_review_key):
        raise HTTPException(
            status_code=401,
            detail="Invalid or missing reviewer credentials.",
        )
