#!/usr/bin/env bash
# RecortePL80E · Lanzador para macOS y Linux
# Sirve la app en 127.0.0.1 (puerto libre a partir de 8765) y la abre en el
# navegador predeterminado. Pulsa Ctrl+C o cierra esta ventana para detenerla.

set -u

cd "$(dirname "$0")" || exit 1

if ! command -v python3 >/dev/null 2>&1; then
  echo "RecortePL80E necesita Python 3 para iniciar el servidor local."
  echo "En macOS puedes instalarlo con: xcode-select --install"
  echo "En Linux: sudo apt install python3   (o el gestor de paquetes de tu distribución)"
  printf "Pulsa Intro para cerrar..."
  read -r _ || true
  exit 1
fi

PORT=""
for candidate in $(seq 8765 8835); do
  if python3 - "$candidate" <<'PY'
import socket
import sys

port = int(sys.argv[1])
sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
try:
    sock.bind(("127.0.0.1", port))
except OSError:
    sys.exit(1)
finally:
    sock.close()
sys.exit(0)
PY
  then
    PORT="$candidate"
    break
  fi
done

if [ -z "$PORT" ]; then
  echo "No se ha encontrado ningún puerto libre entre 8765 y 8835."
  printf "Pulsa Intro para cerrar..."
  read -r _ || true
  exit 1
fi

URL="http://127.0.0.1:${PORT}/"
SERVER_PID=""

cleanup() {
  if [ -n "$SERVER_PID" ] && kill -0 "$SERVER_PID" 2>/dev/null; then
    kill "$SERVER_PID" 2>/dev/null || true
    wait "$SERVER_PID" 2>/dev/null || true
  fi
}
trap cleanup EXIT INT TERM HUP

python3 -m http.server "$PORT" --bind 127.0.0.1 >/dev/null 2>&1 &
SERVER_PID=$!

# Espera breve a que el servidor esté escuchando antes de abrir el navegador.
READY=0
for _ in $(seq 1 50); do
  if ! kill -0 "$SERVER_PID" 2>/dev/null; then
    break
  fi
  if python3 - "$URL" <<'PY'
import sys
import urllib.request

try:
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    with opener.open(sys.argv[1], timeout=1) as response:
        sys.exit(0 if response.status == 200 else 1)
except Exception:
    sys.exit(1)
PY
  then
    READY=1
    break
  fi
  sleep 0.1
done

if [ "$READY" -ne 1 ]; then
  echo "No se pudo iniciar el servidor local de RecortePL80E."
  printf "Pulsa Intro para cerrar..."
  read -r _ || true
  exit 1
fi

if command -v open >/dev/null 2>&1; then
  open "$URL" >/dev/null 2>&1 || true
elif command -v xdg-open >/dev/null 2>&1; then
  xdg-open "$URL" >/dev/null 2>&1 &
else
  python3 -m webbrowser "$URL" >/dev/null 2>&1 || true
fi

echo "RecortePL80E está disponible en: $URL"
echo "Si el navegador no se abre solo, copia esa dirección en tu navegador."
echo "Mientras la app siga abierta, no cierres esta ventana. Pulsa Ctrl+C para detenerla."

wait "$SERVER_PID"
