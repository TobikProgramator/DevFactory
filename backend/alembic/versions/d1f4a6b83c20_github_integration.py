"""github integration: identity credentials, repository connections, webhooks

Revision ID: d1f4a6b83c20
Revises: c5d8e2f71b34
Create Date: 2026-11-16 19:00:00
"""
from alembic import op
import sqlalchemy as sa
from sqlalchemy.dialects import postgresql

revision = 'd1f4a6b83c20'
down_revision = 'c5d8e2f71b34'
branch_labels = None
depends_on = None

TS = lambda: sa.Column('created_at', sa.DateTime(timezone=True), server_default=sa.text('now()'), nullable=False)  # noqa: E731


def upgrade() -> None:
    for col in (sa.Column('login', sa.String(length=100), nullable=True),
                sa.Column('access_token_encrypted', sa.Text(), nullable=True),
                sa.Column('scopes', sa.String(length=400), nullable=True),
                sa.Column('token_updated_at', sa.DateTime(timezone=True), nullable=True),
                sa.Column('token_checked_at', sa.DateTime(timezone=True), nullable=True),
                sa.Column('token_error', sa.String(length=200), nullable=True)):
        op.add_column('user_identities', col)

    op.create_table('github_repo_connections',
    sa.Column('project_id', sa.UUID(), nullable=False),
    sa.Column('connected_by', sa.UUID(), nullable=True),
    sa.Column('repo_id', sa.BigInteger(), nullable=False),
    sa.Column('owner', sa.String(length=100), nullable=False),
    sa.Column('name', sa.String(length=100), nullable=False),
    sa.Column('private', sa.Boolean(), nullable=False),
    sa.Column('default_branch', sa.String(length=255), nullable=True),
    sa.Column('html_url', sa.String(length=400), nullable=False),
    sa.Column('description', sa.Text(), nullable=True),
    sa.Column('permissions', postgresql.JSONB(astext_type=sa.Text()), nullable=False),
    sa.Column('synced_at', sa.DateTime(timezone=True), nullable=True),
    sa.Column('id', sa.UUID(), nullable=False), TS(),
    sa.ForeignKeyConstraint(['project_id'], ['projects.id'], ondelete='CASCADE'),
    sa.ForeignKeyConstraint(['connected_by'], ['users.id'], ondelete='SET NULL'),
    sa.PrimaryKeyConstraint('id'),
    sa.UniqueConstraint('project_id')
    )
    op.create_index(op.f('ix_github_repo_connections_created_at'), 'github_repo_connections', ['created_at'])
    op.create_index(op.f('ix_github_repo_connections_repo_id'), 'github_repo_connections', ['repo_id'])

    op.create_table('github_webhooks',
    sa.Column('connection_id', sa.UUID(), nullable=False),
    sa.Column('created_by', sa.UUID(), nullable=True),
    sa.Column('hook_id', sa.BigInteger(), nullable=False),
    sa.Column('secret_encrypted', sa.Text(), nullable=False),
    sa.Column('events', postgresql.JSONB(astext_type=sa.Text()), nullable=False),
    sa.Column('callback_url', sa.String(length=500), nullable=False),
    sa.Column('last_delivery_at', sa.DateTime(timezone=True), nullable=True),
    sa.Column('last_event', sa.String(length=80), nullable=True),
    sa.Column('last_error', sa.String(length=200), nullable=True),
    sa.Column('deliveries', sa.BigInteger(), nullable=False),
    sa.Column('id', sa.UUID(), nullable=False), TS(),
    sa.ForeignKeyConstraint(['connection_id'], ['github_repo_connections.id'], ondelete='CASCADE'),
    sa.ForeignKeyConstraint(['created_by'], ['users.id'], ondelete='SET NULL'),
    sa.PrimaryKeyConstraint('id'),
    sa.UniqueConstraint('connection_id')
    )
    op.create_index(op.f('ix_github_webhooks_created_at'), 'github_webhooks', ['created_at'])

    op.create_table('github_deliveries',
    sa.Column('webhook_id', sa.UUID(), nullable=False),
    sa.Column('delivery_id', sa.String(length=80), nullable=False),
    sa.Column('event', sa.String(length=60), nullable=False),
    sa.Column('action', sa.String(length=60), nullable=True),
    sa.Column('id', sa.UUID(), nullable=False), TS(),
    sa.ForeignKeyConstraint(['webhook_id'], ['github_webhooks.id'], ondelete='CASCADE'),
    sa.PrimaryKeyConstraint('id'),
    sa.UniqueConstraint('delivery_id')
    )
    op.create_index(op.f('ix_github_deliveries_created_at'), 'github_deliveries', ['created_at'])
    op.create_index(op.f('ix_github_deliveries_webhook_id'), 'github_deliveries', ['webhook_id'])


def downgrade() -> None:
    op.drop_table('github_deliveries')
    op.drop_table('github_webhooks')
    op.drop_table('github_repo_connections')
    for col in ('token_error', 'token_checked_at', 'token_updated_at', 'scopes', 'access_token_encrypted', 'login'):
        op.drop_column('user_identities', col)
