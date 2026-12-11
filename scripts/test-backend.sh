#!/usr/bin/env sh
# Run the backend test suite against PostgreSQL, Redis and the real execution service, all in throw-away
# containers (docker-compose.test.yml). Extra arguments go to pytest, e.g. ./scripts/test-backend.sh -k github
set -eu
cd "$(dirname "$0")/.."
compose="docker compose -f docker-compose.test.yml"
trap '$compose down -v --remove-orphans >/dev/null 2>&1' EXIT
$compose build -q
$compose run --rm tests python -m pytest tests -q "$@"
