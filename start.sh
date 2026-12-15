#!/usr/bin/env bash
cd "$(dirname "$0")"
command -v node >/dev/null || { echo "Встановіть Node.js: https://nodejs.org"; exit 1; }
[ -d node_modules ] || npm install
if [ ! -f .env ]; then cp .env.example .env; echo "Вставте ANTHROPIC_API_KEY у файл .env і запустіть знову."; exit 0; fi
(sleep 2; (open http://localhost:3000 || xdg-open http://localhost:3000) >/dev/null 2>&1) &
node server.js
