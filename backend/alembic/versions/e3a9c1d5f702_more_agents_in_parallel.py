"""More agents in parallel: projects still on the old default of 3 move to the new default of 6.

Revision ID: e3a9c1d5f702
Revises: d1f4a6b83c20
"""
from alembic import op

revision = 'e3a9c1d5f702'
down_revision = 'd1f4a6b83c20'
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("UPDATE project_configs SET max_concurrent_agents = 6 WHERE max_concurrent_agents = 3")


def downgrade() -> None:
    op.execute("UPDATE project_configs SET max_concurrent_agents = 3 WHERE max_concurrent_agents = 6")
