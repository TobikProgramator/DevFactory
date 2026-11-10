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

    rate_limit_per_minute: int = 600
    login_rate_limit_per_minute: int = 10


@lru_cache
def get_settings() -> Settings:
    return Settings()
