#!/bin/bash
# ══════════════════════════════════════════════════════════════════════════
# ec2-setup.sh — prepara una EC2 para correr los E2E de PjgFactSalud
#
# Instala Chrome (para Puppeteer) y Node.js (para el runner) si no existen.
# Idempotente: se puede correr muchas veces sin romper nada.
#
# Uso:
#   ssh ubuntu@ec2 'bash -s' < ec2-setup.sh
#   # o
#   ssh ubuntu@ec2 'sudo bash /home/ubuntu/canon/frontend/qa/ec2-setup.sh'
# ══════════════════════════════════════════════════════════════════════════
set -euo pipefail

echo "═══ ec2-setup: preparando entorno para E2E ═══"

# ── Chrome (Puppeteer necesita el binario del sistema) ───────────────────
CHROME_BIN=$(which google-chrome-stable 2>/dev/null || which chromium-browser 2>/dev/null || which chromium 2>/dev/null || echo "")
if [ -n "$CHROME_BIN" ]; then
  echo "✔ Chrome ya instalado: $CHROME_BIN"
else
  echo "── instalando Chromium ──"
  if command -v apt-get &>/dev/null; then
    sudo apt-get update -qq
    sudo apt-get install -y -qq chromium-browser || sudo apt-get install -y -qq chromium
  elif command -v yum &>/dev/null; then
    sudo yum install -y chromium
  else
    echo "✖ gestor de paquetes no reconocido. Instala Chrome manualmente." >&2
    exit 1
  fi
  CHROME_BIN=$(which chromium-browser 2>/dev/null || which chromium 2>/dev/null || echo "")
  if [ -z "$CHROME_BIN" ]; then
    echo "✖ Chrome no se pudo instalar." >&2
    exit 1
  fi
  echo "✔ Chromium instalado: $CHROME_BIN"
fi

# ── Node.js (el runner usa ES modules) ──────────────────────────────────
NODE_BIN=$(which node 2>/dev/null || echo "")
NODE_OK=0
if [ -n "$NODE_BIN" ]; then
  NODE_VER=$(node -v 2>/dev/null | sed 's/v//' | cut -d. -f1)
  if [ "$NODE_VER" -ge 18 ] 2>/dev/null; then
    NODE_OK=1
  fi
fi

if [ "$NODE_OK" = 0 ]; then
  echo "── instalando Node.js 22 LTS ──"
  if command -v apt-get &>/dev/null; then
    curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
    sudo apt-get install -y -qq nodejs
  elif command -v yum &>/dev/null; then
    curl -fsSL https://rpm.nodesource.com/setup_22.x | sudo bash -
    sudo yum install -y nodejs
  else
    echo "✖ No se pudo instalar Node.js. Instálalo manualmente (>= 18)." >&2
    exit 1
  fi
  echo "✔ Node.js instalado: $(node -v)"
else
  echo "✔ Node.js ya instalado: $(node -v)"
fi

# ── Dependencias del frontend (node_modules) ─────────────────────────────
FRONTEND_DIR="/home/ubuntu/canon/frontend"
if [ -d "$FRONTEND_DIR" ]; then
  echo "── instalando dependencias del frontend ──"
  cd "$FRONTEND_DIR"
  if [ ! -d "node_modules" ] || [ "package.json" -nt "node_modules/.package-lock.json" ]; then
    npm ci --ignore-scripts 2>/dev/null || npm install --ignore-scripts
    echo "✔ dependencias instaladas"
  else
    echo "✔ dependencias actualizadas"
  fi
else
  echo "⚠ directorio $FRONTEND_DIR no encontrado (¿está clonado canón?)"
fi

# ── Verificar que el backend está corriendo ──────────────────────────────
echo "── verificando servicios ──"
if curl -sf http://127.0.0.1:4010/api/health >/dev/null 2>&1 || \
   curl -sf http://127.0.0.1:5010/api/health >/dev/null 2>&1; then
  echo "✔ backend respondiendo"
else
  echo "⚠ backend no responde en 4010 ni 5010. Los tests API-real fallarán."
fi

# ── Verificar que el frontend está corriendo ─────────────────────────────
if curl -sf http://127.0.0.1:4000/ >/dev/null 2>&1 || \
   curl -sf http://127.0.0.1:5000/ >/dev/null 2>&1; then
  echo "✔ frontend respondiendo"
else
  echo "⚠ frontend no responde en 4000 ni 5000."
fi

echo ""
echo "═══ ec2-setup: entorno listo ═══"
echo ""
echo "Para correr los E2E:"
echo "  ssh ubuntu@ec2 'cd /home/ubuntu/canon/frontend && E2E_BASE=http://127.0.0.1:5000 node qa/runner.mjs'"
echo ""
echo "O usar el script wrapper:"
echo "  ssh ubuntu@ec2 'sudo /home/ubuntu/qa-run-ec2.sh'"
