#!/bin/bash
# Wraps a page source the way the host does, so it can be opened locally. Usage: wrap-local.sh <source file> [output file]
# Without an output file it writes index.html next to this script.
SRC="$1"
[ -f "$SRC" ] || { echo "usage: $0 <page source file>" >&2; exit 1; }
OUT="${2:-$(cd "$(dirname "$0")" && pwd)/index.html}"
{
  printf '%s\n' '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover"><style>:root{color-scheme:light;padding-top:env(safe-area-inset-top,0px);padding-bottom:env(safe-area-inset-bottom,0px)}body{margin:0;font:14px system-ui,sans-serif}img{max-width:100%}[hidden]{display:none!important}</style></head><body>'
  cat "$SRC"
  printf '%s\n' '</body></html>'
} > "$OUT"
echo "wrote $OUT"
