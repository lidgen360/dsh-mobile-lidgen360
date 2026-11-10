#!/usr/bin/env bash
# Apply the SameSite=Lax browser-session cookie fix to an installed `dsh`
# package (the one `command -v dsh` resolves). The package upgrade replaces the
# patched file, so rerun this after every upgrade.
set -euo pipefail

BIN="$(command -v dsh || true)"
if [ -z "$BIN" ]; then
  echo "dsh not found on PATH" >&2
  exit 1
fi

PKG="$(node -e "
const path = require('path')
const fs = require('fs')
let dir = path.dirname(fs.realpathSync(process.argv[1]))
while (!fs.existsSync(path.join(dir, 'package.json'))) dir = path.dirname(dir)
process.stdout.write(dir)
" "$BIN")"

FILE="$PKG/node_modules/@deepseek-ai/dsh-client-connection/lib/index.js"
if [ ! -f "$FILE" ]; then
  echo "connection package not found at $FILE" >&2
  exit 1
fi

node -e "
const fs = require('fs')
const file = process.argv[1]
const before = fs.readFileSync(file, 'utf8')
const after = before.replaceAll('SameSite=Strict', 'SameSite=Lax')
if (before === after) {
  console.log('already patched:', file)
  process.exit(0)
}
fs.writeFileSync(file, after)
console.log('patched:', file)
" "$FILE"

echo "restart 'dsh web' for the new cookie attribute to take effect"
