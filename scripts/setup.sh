#!/usr/bin/env bash
# Generates .env with fresh local secrets. Safe to re-run: existing values are kept.
set -euo pipefail
cd "$(dirname "$0")/.."
touch .env
chmod 600 .env
gen() { python3 -c "import secrets;print(secrets.token_urlsafe($1))"; }
fernet() { python3 -c "import base64,os;print(base64.urlsafe_b64encode(os.urandom(32)).decode())"; }
ensure() { grep -q "^$1=" .env || echo "$1=$2" >> .env; }
ensure POSTGRES_PASSWORD "$(gen 24)"
ensure RUNNER_TOKEN "$(gen 32)"
ensure DEVFACTORY_SECRET_KEY "$(fernet)"
grep -q "^ANTHROPIC_API_KEY=" .env || echo "ANTHROPIC_API_KEY=" >> .env
grep -q "^OPENAI_API_KEY=" .env || echo "OPENAI_API_KEY=" >> .env
for k in GOOGLE_CLIENT_ID GOOGLE_CLIENT_SECRET ALLOWED_EMAILS GITHUB_CLIENT_ID GITHUB_CLIENT_SECRET GITHUB_WEBHOOK_BASE_URL; do grep -q "^$k=" .env || echo "$k=" >> .env; done
echo ".env ready. Sign-in needs GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET and ALLOWED_EMAILS (see README)."
echo "Provider keys are optional here; you can also add them in Settings → Providers."
