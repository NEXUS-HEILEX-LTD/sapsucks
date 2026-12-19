#!/usr/bin/env bash
# Prints a code block of a document, so that CI runs the commands as people read them. The line before
# the block marks it: <!-- CI runs this: NAME -->
set -euo pipefail

commands=$(awk -v marker="<!-- CI runs this: $2 -->" '
  $0 == marker { wanted = 1; next }
  /^```/ { inside = !inside; if (!inside) wanted = 0; next }
  inside && wanted' "$1")
[ -n "$commands" ] || { echo "$1 has no commands marked $2" >&2; exit 1; }
echo "$commands"
