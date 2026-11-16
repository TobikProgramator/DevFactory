"""GitHub integration: the repository a project is connected to, its webhook, and delivery ids for idempotency.

A connection is a *link* between a DevFactory project and a GitHub repository. It never replaces the project's
own local repository, and nothing is copied in either direction without an explicit, confirmed action.
"""
import uuid
from datetime import datetime

from sqlalchemy import BigInteger, Boolean, DateTime, ForeignKey, String, Text
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column

from .base import Base, TimestampMixin, UUIDMixin


class GitHubRepoConnection(Base, UUIDMixin, TimestampMixin):
    __tablename__ = "github_repo_connections"
    project_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("projects.id", ondelete="CASCADE"), unique=True)
    connected_by: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"), nullable=True)
    repo_id: Mapped[int] = mapped_column(BigInteger, index=True)  # GitHub's stable numeric id
    owner: Mapped[str] = mapped_column(String(100))
    name: Mapped[str] = mapped_column(String(100))
    private: Mapped[bool] = mapped_column(Boolean, default=True)
    default_branch: Mapped[str | None] = mapped_column(String(255), nullable=True)
    html_url: Mapped[str] = mapped_column(String(400))
    description: Mapped[str | None] = mapped_column(Text, nullable=True)
    permissions: Mapped[dict] = mapped_column(JSONB, default=dict)  # as seen by the user who last synced
    synced_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)

    @property
    def full_name(self) -> str:
        return f"{self.owner}/{self.name}"


class GitHubWebhook(Base, UUIDMixin, TimestampMixin):
    """A webhook DevFactory registered on a connected repository. The secret is encrypted at rest."""
    __tablename__ = "github_webhooks"
    connection_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("github_repo_connections.id", ondelete="CASCADE"),
                                                     unique=True)
    created_by: Mapped[uuid.UUID | None] = mapped_column(ForeignKey("users.id", ondelete="SET NULL"), nullable=True)
    hook_id: Mapped[int] = mapped_column(BigInteger)
    secret_encrypted: Mapped[str] = mapped_column(Text)
    events: Mapped[list] = mapped_column(JSONB, default=list)
    callback_url: Mapped[str] = mapped_column(String(500))
    last_delivery_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), nullable=True)
    last_event: Mapped[str | None] = mapped_column(String(80), nullable=True)
    last_error: Mapped[str | None] = mapped_column(String(200), nullable=True)
    deliveries: Mapped[int] = mapped_column(BigInteger, default=0)


class GitHubDelivery(Base, UUIDMixin, TimestampMixin):
    """One accepted delivery: just enough to ignore a repeat. Payloads are not stored."""
    __tablename__ = "github_deliveries"
    webhook_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("github_webhooks.id", ondelete="CASCADE"), index=True)
    delivery_id: Mapped[str] = mapped_column(String(80), unique=True)
    event: Mapped[str] = mapped_column(String(60))
    action: Mapped[str | None] = mapped_column(String(60), nullable=True)
