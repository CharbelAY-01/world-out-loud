#!/bin/sh
# HTTPS when the laptop's server certificate is mounted (phones need HTTPS for camera / microphone),
# plain HTTP otherwise (fine on this computer only: http://localhost).
set -e
cd /app/backend
PORT="${WOL_PORT:-8443}"
if [ -f /certs/wol-server.pem ] && [ -f /certs/wol-server-key.pem ]; then
  echo "World Out Loud: https on port $PORT (certificate from /certs)"
  exec python -m uvicorn app.main:app --host 0.0.0.0 --port "$PORT" \
    --ssl-certfile /certs/wol-server.pem --ssl-keyfile /certs/wol-server-key.pem
fi
echo "World Out Loud: no certificate mounted -> http on port $PORT (phones cannot use the camera over http)"
exec python -m uvicorn app.main:app --host 0.0.0.0 --port "$PORT"
