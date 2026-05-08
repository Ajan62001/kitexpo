#!/bin/bash
# Quest Kit Explorer — unified launcher
# Works fully offline: Python wheels are bundled; node_modules is pre-installed.

set -e
SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"

echo "======================================"
echo "  Quest Kit Explorer"
echo "======================================"

# ── Python deps (offline, from bundled wheels) ─────────────────────────────
echo ""
echo "[1/3] Checking Python dependencies..."
if ! python3 -c "import uvicorn" 2>/dev/null; then
    echo "      Installing Python packages from bundled wheels (no internet needed)..."
    pip3 install \
        --no-index \
        --find-links "$SCRIPT_DIR/backend/wheels" \
        --quiet \
        -r "$SCRIPT_DIR/backend/requirements.txt"
    echo "      Done."
else
    echo "      Already installed — skipping."
fi

# ── Backend ────────────────────────────────────────────────────────────────
echo ""
echo "[2/3] Starting backend (http://localhost:8000)..."
cd "$SCRIPT_DIR/backend"
python3 -m uvicorn main:app --host 0.0.0.0 --port 8000 &
BACKEND_PID=$!
sleep 2

# Verify backend started
if ! kill -0 $BACKEND_PID 2>/dev/null; then
    echo "ERROR: Backend failed to start. Check logs above."
    exit 1
fi
echo "      Backend running (PID $BACKEND_PID)."

# ── Frontend ───────────────────────────────────────────────────────────────
echo ""
echo "[3/3] Starting frontend (http://localhost:3000)..."
cd "$SCRIPT_DIR/frontend"

# Use pre-built production server if .next/BUILD_ID exists, else dev server
if [ -f ".next/BUILD_ID" ]; then
    node_modules/.bin/next start --port 3000 &
else
    node_modules/.bin/next dev --port 3000 &
fi
FRONTEND_PID=$!

# ── Ready ──────────────────────────────────────────────────────────────────
echo ""
echo "======================================"
echo "  Ready!"
echo "  Open: http://localhost:3000"
echo "======================================"
echo ""
echo "  Press Ctrl+C to stop."
echo ""

trap "echo ''; echo 'Stopping...'; kill $BACKEND_PID $FRONTEND_PID 2>/dev/null; exit 0" INT TERM
wait
