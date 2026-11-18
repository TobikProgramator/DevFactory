"""Count how often the Tech Lead has stepped in on a stuck task.

Revision ID: f4b2d8e6a913
Revises: e3a9c1d5f702
"""
import sqlalchemy as sa
from alembic import op

revision = 'f4b2d8e6a913'
down_revision = 'e3a9c1d5f702'
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("tasks", sa.Column("escalations", sa.Integer(), nullable=False, server_default="0"))


def downgrade() -> None:
    op.drop_column("tasks", "escalations")
