#!/usr/bin/env bash
# Plannotate installer: copies skills into ~/.claude/skills/ and merges the
# plan-review hook into ~/.claude/settings.json (existing settings preserved).
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
SKILLS_DIR="$HOME/.claude/skills"
SETTINGS="$HOME/.claude/settings.json"

command -v node >/dev/null 2>&1 || { echo "error: node >= 18 is required" >&2; exit 1; }

mkdir -p "$SKILLS_DIR"
cp -R "$HERE/skills/plannotate" "$SKILLS_DIR/"
cp -R "$HERE/skills/plannotate-review" "$SKILLS_DIR/"
echo "✓ skills installed to $SKILLS_DIR"

node - "$SETTINGS" <<'EOF'
const fs = require("fs");
const file = process.argv[2];
let settings = {};
if (fs.existsSync(file)) {
  const raw = fs.readFileSync(file, "utf8").trim();
  if (raw) settings = JSON.parse(raw); // throws on malformed settings: fix by hand first
  fs.copyFileSync(file, file + ".plannotate-backup");
}
settings.hooks = settings.hooks || {};
const pr = (settings.hooks.PermissionRequest = settings.hooks.PermissionRequest || []);
const already = pr.some(e => e.matcher === "ExitPlanMode" &&
  (e.hooks || []).some(h => (h.command || "").includes("plannotate/server.mjs")));
if (already) {
  console.log("✓ plan-review hook already present — settings unchanged");
} else {
  pr.unshift({
    matcher: "ExitPlanMode",
    hooks: [{
      type: "command",
      command: 'node "$HOME/.claude/skills/plannotate/server.mjs" hook',
      timeout: 86400,
      statusMessage: "Plan review open in your browser — annotate and approve there",
    }],
  });
  fs.writeFileSync(file, JSON.stringify(settings, null, 2) + "\n");
  console.log("✓ plan-review hook added to " + file + " (backup: .plannotate-backup)");
}
EOF

echo
echo "Done. Restart Claude Code, then try /plannotate-review — or just enter"
echo "plan mode: the next plan Claude proposes opens in your browser."
