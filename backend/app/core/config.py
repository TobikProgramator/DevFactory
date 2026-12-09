"""Application settings. Every secret comes from the environment; nothing is hardcoded."""
from functools import lru_cache

from pydantic import Field
from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=".env", extra="ignore")

    database_url: str = "postgresql+asyncpg://devfactory:devfactory@localhost:5432/devfactory"
    redis_url: str = "redis://localhost:6379/0"
    runner_url: str = "http://localhost:8100"
    runner_token: str = ""
    secret_key: str = Field("", alias="DEVFACTORY_SECRET_KEY")
    frontend_origin: str = "http://localhost:3000"
    preview_host: str = "localhost"
    cookie_secure: bool = False
    session_hours: int = 24 * 7
    auto_resume_workflows: bool = False
    log_level: str = "INFO"

    # Optional provider credentials from the environment (the settings UI is the other path).
    anthropic_api_key: str = ""
    openai_api_key: str = ""
    openai_base_url: str = ""

    # Sign in with Google (OAuth 2.0 / OpenID Connect). The redirect URI registered with Google must be
    # {frontend_origin}/api/auth/google/callback. Only addresses in allowed_emails may sign in.
    google_client_id: str = ""
    google_client_secret: str = ""
    allowed_emails: str = ""

    # GitHub OAuth app (sign-in, account linking, repository features). Its callback URL must be
    # {frontend_origin}/api/auth/github/callback. Webhooks need a publicly reachable base URL that forwards to
    # this installation (a tunnel or reverse proxy); without it, webhooks cannot be registered.
    github_client_id: str = ""
    github_client_secret: str = ""
    github_webhook_base_url: str = ""

    # Local development only: a "Sign in as dev" button that skips OAuth and signs in as the local
    # administrator "dev". Anyone who can reach the frontend gets in, so never enable it on a reachable server.
    dev_login: bool = False

    @property
    def github_configured(self) -> bool:
        return bool(self.github_client_id and self.github_client_secret)

    @property
    def google_configured(self) -> bool:
        return bool(self.google_client_id and self.google_client_secret)

    @property
    def allowed_email_set(self) -> set[str]:
        return {e.strip().lower() for e in self.allowed_emails.replace(";", ",").split(",") if e.strip()}

    rate_limit_per_minute: int = 600
    login_rate_limit_per_minute: int = 10


@lru_cache
def get_settings() -> Settings:
    return Settings()
