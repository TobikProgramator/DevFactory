"""The person's controls: questions to them, approval gates, per-round budgets.

Revision ID: a7c3e9f1b245
Revises: f4b2d8e6a913
"""
import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision = 'a7c3e9f1b245'
down_revision = 'f4b2d8e6a913'
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("tasks", sa.Column("question", sa.Text(), nullable=True))
    op.add_column("project_configs", sa.Column("ask_policy", sa.String(16), nullable=False, server_default="blockers"))
    op.add_column("project_configs", sa.Column("approvals", postgresql.JSONB(), nullable=False, server_default="{}"))
    op.add_column("project_configs", sa.Column("round_budget_usd", sa.Float(), nullable=True))
    op.add_column("project_configs", sa.Column("round_minutes", sa.Integer(), nullable=True))


def downgrade() -> None:
    for col in ("round_minutes", "round_budget_usd", "approvals", "ask_policy"):
        op.drop_column("project_configs", col)
    op.drop_column("tasks", "question")
