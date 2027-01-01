import hashlib
import hmac
import os
import re
from pathlib import Path

from dotenv import dotenv_values


PROJECT_ROOT = Path(__file__).resolve().parent.parent.parent
SECRET_ENV_KEY = "CDSS_PSEUDONYMIZATION_SECRET"


def _load_secret() -> bytes:
    secret = os.getenv(SECRET_ENV_KEY)

    if not secret:
        env_file = PROJECT_ROOT / ".env"
        if env_file.exists():
            secret = dotenv_values(env_file).get(SECRET_ENV_KEY)

    if not secret or not re.fullmatch(r"[0-9a-f]{64}", secret):
        raise RuntimeError(
            "A valid persistent CDSS pseudonymization secret is required."
        )

    return bytes.fromhex(secret)


def pseudonymize_identifier(identifier: str, namespace: str) -> str:
    """Return a stable, namespace-separated opaque identifier."""
    if not isinstance(identifier, str) or not identifier.strip():
        raise ValueError("Identifier must be a non-empty string.")

    allowed_namespaces = {"patient", "case", "reviewer", "workflow"}
    if namespace not in allowed_namespaces:
        raise ValueError("Unsupported pseudonymization namespace.")

    message = f"cdss:v1:{namespace}:{identifier.strip()}".encode("utf-8")
    digest = hmac.new(_load_secret(), message, hashlib.sha256).hexdigest()

    prefixes = {
        "patient": "PT",
        "case": "CS",
        "reviewer": "RV",
        "workflow": "WF",
    }

    return f"{prefixes[namespace]}-{digest}"


def pseudonymize_patient_id(identifier: str) -> str:
    return pseudonymize_identifier(identifier, "patient")


def pseudonymize_case_id(identifier: str) -> str:
    return pseudonymize_identifier(identifier, "case")


def pseudonymize_reviewer_id(identifier: str) -> str:
    return pseudonymize_identifier(identifier, "reviewer")


def pseudonymize_workflow_id(identifier: str) -> str:
    return pseudonymize_identifier(identifier, "workflow")
