"""google sign-in: external identities replace passwords

Revision ID: b7e2c41d9a10
Revises: 56624a941d87
Create Date: 2026-11-16 17:00:00
"""
from alembic import op
import sqlalchemy as sa

revision = 'b7e2c41d9a10'
down_revision = '56624a941d87'
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column('users', sa.Column('email', sa.String(length=320), nullable=True))
    op.add_column('users', sa.Column('display_name', sa.String(length=200), nullable=True))
    op.add_column('users', sa.Column('avatar_url', sa.Text(), nullable=True))
    op.create_unique_constraint('uq_users_email', 'users', ['email'])
    # Passwords are gone. Existing accounts keep their projects and are claimed by the first allowed
    # Google sign-in (see app/api/auth.py).
    op.drop_column('users', 'password_hash')
    # Sessions created by password sign-in end now.
    op.execute('DELETE FROM user_sessions')

    op.create_table('user_identities',
    sa.Column('user_id', sa.UUID(), nullable=False),
    sa.Column('provider', sa.String(length=32), nullable=False),
    sa.Column('subject', sa.String(length=255), nullable=False),
    sa.Column('email', sa.String(length=320), nullable=True),
    sa.Column('last_login_at', sa.DateTime(timezone=True), nullable=True),
    sa.Column('id', sa.UUID(), nullable=False),
    sa.Column('created_at', sa.DateTime(timezone=True), server_default=sa.text('now()'), nullable=False),
    sa.ForeignKeyConstraint(['user_id'], ['users.id'], ondelete='CASCADE'),
    sa.PrimaryKeyConstraint('id'),
    sa.UniqueConstraint('provider', 'subject')
    )
    op.create_index(op.f('ix_user_identities_created_at'), 'user_identities', ['created_at'], unique=False)
    op.create_index(op.f('ix_user_identities_user_id'), 'user_identities', ['user_id'], unique=False)


def downgrade() -> None:
    op.drop_index(op.f('ix_user_identities_user_id'), table_name='user_identities')
    op.drop_index(op.f('ix_user_identities_created_at'), table_name='user_identities')
    op.drop_table('user_identities')
    # Password sign-in cannot be restored: nobody has a password any more. Accounts get an unusable hash.
    op.add_column('users', sa.Column('password_hash', sa.String(length=255), nullable=False, server_default='!'))
    op.alter_column('users', 'password_hash', server_default=None)
    op.drop_constraint('uq_users_email', 'users', type_='unique')
    op.drop_column('users', 'avatar_url')
    op.drop_column('users', 'display_name')
    op.drop_column('users', 'email')
