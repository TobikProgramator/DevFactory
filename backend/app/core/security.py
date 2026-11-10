"""Password hashing, session tokens and at-rest encryption of provider credentials."""
import hashlib
import secrets

from argon2 import PasswordHasher
from argon2.exceptions import VerifyMismatchError
from cryptography.fernet import Fernet, InvalidToken

from .config import get_settings

_hasher = PasswordHasher()


def hash_password(password: str) -> str:
    return _hasher.hash(password)


def verify_password(password: str, hashed: str) -> bool:
    try:
        return _hasher.verify(hashed, password)
    except (VerifyMismatchError, Exception):
        return False


def new_token() -> str:
    return secrets.token_urlsafe(32)


def token_hash(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


def _fernet() -> Fernet:
    key = get_settings().secret_key
    if not key:
        raise RuntimeError("DEVFACTORY_SECRET_KEY is not set; run ./scripts/setup.sh")
    return Fernet(key.encode())


def encrypt_secret(value: str) -> str:
    return _fernet().encrypt(value.encode()).decode()


def decrypt_secret(value: str) -> str | None:
    try:
        return _fernet().decrypt(value.encode()).decode()
    except (InvalidToken, ValueError):
        return None


def secret_hint(value: str) -> str:
    return f"…{value[-4:]}" if len(value) >= 8 else "…"


SENSITIVE_KEYS = ("api_key", "apikey", "token", "secret", "password", "authorization")


def redact(obj, depth: int = 0):
    """Recursively mask values under sensitive keys before anything is logged or stored."""
    if depth > 6:
        return "…"
    if isinstance(obj, dict):
        return {k: ("[redacted]" if any(s in str(k).lower() for s in SENSITIVE_KEYS) else redact(v, depth + 1))
                for k, v in obj.items()}
    if isinstance(obj, list):
        return [redact(v, depth + 1) for v in obj]
    return obj
