"""user preferences and session details

Revision ID: c5d8e2f71b34
Revises: b7e2c41d9a10
Create Date: 2026-11-16 18:00:00
"""
from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

revision = 'c5d8e2f71b34'
down_revision = 'b7e2c41d9a10'
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column('users', sa.Column('preferences', postgresql.JSONB(astext_type=sa.Text()), nullable=False,
                                     server_default=sa.text("'{}'::jsonb")))
    op.alter_column('users', 'preferences', server_default=None)
    op.add_column('user_sessions', sa.Column('ip', sa.String(length=64), nullable=True))
    op.add_column('user_sessions', sa.Column('user_agent', sa.String(length=400), nullable=True))


def downgrade() -> None:
    op.drop_column('user_sessions', 'user_agent')
    op.drop_column('user_sessions', 'ip')
    op.drop_column('users', 'preferences')
