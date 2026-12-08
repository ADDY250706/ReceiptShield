#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

PYTHON_BIN="${PYTHON_BIN:-$ROOT_DIR/.venv/bin/python}"
if [ ! -x "$PYTHON_BIN" ]; then
  PYTHON_BIN="$(command -v python3)"
fi

if [ -f "$ROOT_DIR/.env" ]; then
  set -a
  # shellcheck disable=SC1091
  source "$ROOT_DIR/.env"
  set +a
fi

TEST_SCHEMA="test_run_$(date +%s)_$$"
export PG_SCHEMA="$TEST_SCHEMA"
export DISABLE_BACKGROUND_PURGE="1"

cleanup() {
  PYTHONPATH="$ROOT_DIR" "$PYTHON_BIN" -c "
import os, psycopg
url = os.getenv('SUPABASE_DB_URL', '').strip()
if url:
    with psycopg.connect(url, sslmode='require', autocommit=True) as conn:
        conn.execute('DROP SCHEMA IF EXISTS \"$TEST_SCHEMA\" CASCADE')
" >/dev/null 2>&1 || true
}
trap cleanup EXIT

echo "========================================"
echo " ReceiptShield Full Test Gate"
echo " Isolated Postgres Schema: $PG_SCHEMA"
echo "========================================"

echo ""
echo "[1/4] Creating isolated test schema & tables..."
PYTHONPATH="$ROOT_DIR" "$PYTHON_BIN" -c "
import os, psycopg
url = os.environ['SUPABASE_DB_URL']
with psycopg.connect(url, sslmode='require', autocommit=True) as conn:
    conn.execute('CREATE SCHEMA IF NOT EXISTS \"$PG_SCHEMA\"')
from backend.database import initialize_db
initialize_db()
"

echo ""
echo "[2/4] Running backend tests + fixture smoke suite..."
for f in "$ROOT_DIR"/backend/tests/test_*.py "$ROOT_DIR/tests/test_fixtures_smoke.py"; do
  echo "  -> $(basename "$f")"
  if [ "$(basename "$f")" = "test_supabase_trash_and_audit.py" ]; then
    USE_REAL_SUPABASE_STORAGE=1 PYTHONPATH="$ROOT_DIR" "$PYTHON_BIN" "$ROOT_DIR/tests/run_isolated.py" "$f"
  else
    PYTHONPATH="$ROOT_DIR" "$PYTHON_BIN" "$ROOT_DIR/tests/run_isolated.py" "$f"
  fi
done

echo ""
echo "[3/4] Running AI engine parser & currency tests..."
PYTHONPATH="$ROOT_DIR" "$PYTHON_BIN" "$ROOT_DIR/ai_engine/test_receipt_parser.py"

echo ""
echo "[4/4] Running frontend unit tests, lint, and production build..."
npm --prefix "$ROOT_DIR/frontend" run test:all

if [ "${WITH_LIVE_SMOKE:-0}" = "1" ]; then
  echo ""
  echo "[LIVE] Checking running local services..."
  curl -fsS http://127.0.0.1:8000/health
  echo ""
  curl -fsS -o /dev/null -w "Backend /docs HTTP %{http_code}\n" http://127.0.0.1:8000/docs
  curl -fsS -o /dev/null -w "Frontend HTTP %{http_code}\n" http://localhost:5173/
fi

echo ""
echo "ALL TEST GATES PASSED."
