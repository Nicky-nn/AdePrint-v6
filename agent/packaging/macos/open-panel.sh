#!/usr/bin/env bash
set -euo pipefail

PANEL_URL="${ADEPRINT_PANEL_URL:-http://panel.tudominio.com:7777}"
CHROME_BIN="/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"
EDGE_BIN="/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge"

if [ -x "$CHROME_BIN" ]; then
  exec "$CHROME_BIN" --app="$PANEL_URL" >/dev/null 2>&1 &
elif [ -x "$EDGE_BIN" ]; then
  exec "$EDGE_BIN" --app="$PANEL_URL" >/dev/null 2>&1 &
else
  exec open "$PANEL_URL"
fi
