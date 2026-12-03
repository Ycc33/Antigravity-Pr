#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "$0")" && pwd)"
TARGET_DIR="${HOME}/.gemini/config/plugins/agy-pr-review"

if [[ ! -f "$ROOT_DIR/bin/server.cjs" || ! -f "$ROOT_DIR/ui/app.html" ]]; then
  echo "Building artifacts first..."
  (cd "$ROOT_DIR" && npm install --engine-strict=false && npm run build)
fi

mkdir -p \
  "$TARGET_DIR/assets" \
  "$TARGET_DIR/bin" \
  "$TARGET_DIR/ui" \
  "$TARGET_DIR/skills/pr-review" \
  "$TARGET_DIR/rules"

cp "$ROOT_DIR/plugin.json" "$TARGET_DIR/plugin.json"
cp "$ROOT_DIR/mcp_config.json" "$TARGET_DIR/mcp_config.json"
cp "$ROOT_DIR/assets/logo.svg" "$TARGET_DIR/assets/logo.svg"
cp "$ROOT_DIR/bin/server.cjs" "$TARGET_DIR/bin/server.cjs"
cp "$ROOT_DIR/ui/app.html" "$TARGET_DIR/ui/app.html"
cp "$ROOT_DIR/skills/pr-review/SKILL.md" "$TARGET_DIR/skills/pr-review/SKILL.md"
cp "$ROOT_DIR/rules/AGENTS.md" "$TARGET_DIR/rules/AGENTS.md"
chmod +x "$TARGET_DIR/bin/server.cjs"

echo "Installed agy-pr-review plugin to: $TARGET_DIR"
