# Plannotate

**A local, browser-based review surface for Claude Code — annotate plans and review diffs before your agent runs with them.**

Inspired by [plannotator](https://github.com/backnotprop/plannotator), rebuilt from scratch as a pair of zero-dependency Claude Code skills with a redesigned UI. One Node script, two HTML files, no build step, no npm install.

| Plan review (light) | Plan review (dark) | Code review |
|---|---|---|
| ![Plan review, light theme](assets/plannotate-light.png) | ![Plan review, dark theme](assets/plannotate-dark.png) | ![Code review](assets/plannotate-review.png) |

## What it does

**Plan review — automatic.** A `PermissionRequest` hook on `ExitPlanMode` opens every plan Claude proposes in your browser. Select any passage to **comment**, **suggest an edit**, or mark it for **deletion**; annotations collect in a margin rail beside the text. Then:

- **Approve** — Claude proceeds.
- **Approve with notes** — your notes are injected into the approved plan as implementation notes.
- **Request changes** — Claude gets your annotations as structured feedback and must revise the plan before exiting plan mode again.
- **Skip review** — falls back to Claude Code's built-in approval dialog. The hook is fail-open: any error does the same, so plan mode can never get stuck.

**Code review — `/plannotate-review`.** Opens your working tree's diff vs `HEAD` (or any base ref), including untracked files, in a diff viewer. Comment on lines, optionally attach exact replacement suggestions, then approve or request changes. Claude is instructed to verify each finding against the code before fixing it.

**Annotate anything — `/plannotate <file>`.** The same annotation surface for any markdown file.

Every decision is snapshotted to `~/.plannotate/history/`.

## Install

Requires Node ≥ 18 and Claude Code.

```bash
git clone https://github.com/aatmik-panse/plannotate.git
cd plannotate
./install.sh
```

The installer copies the two skills into `~/.claude/skills/` and adds the plan-review hook to `~/.claude/settings.json` (it merges — your existing settings are untouched). Restart Claude Code to pick it up.

Prefer to look before you leap? The hook it adds is exactly:

```json
{
  "hooks": {
    "PermissionRequest": [
      {
        "matcher": "ExitPlanMode",
        "hooks": [
          {
            "type": "command",
            "command": "node \"$HOME/.claude/skills/plannotate/server.mjs\" hook",
            "timeout": 86400
          }
        ]
      }
    ]
  }
}
```

## Usage

```
/plannotate <file.md>        annotate any markdown file
/plannotate-review           review uncommitted changes vs HEAD
/plannotate-review main      review vs a base ref
```

Plan review needs no command — the next time Claude proposes a plan, it opens in your browser.

**Keyboard:** `A` approve · `R` request changes · `⌘⏎` save comment · `Esc` cancel · `T` theme · `?` help.

## Configuration

| Env var | Effect |
|---|---|
| `PLANNOTATE_BROWSER` | Open reviews in a specific browser (e.g. `"Google Chrome"`) |

Theme preference persists via cookie (ports are random per session, so localStorage wouldn't stick).

## How it works

```
Claude calls ExitPlanMode
  → PermissionRequest hook runs server.mjs with the event on stdin
  → local server (127.0.0.1, random port) serves the review UI, opens your browser
  → you annotate and decide
  → stdout: hook decision JSON
      approve        → behavior: "allow" (tool_input echoed as updatedInput)
      approve+notes  → allow, notes appended into updatedInput.plan
      request changes→ behavior: "deny" with serialized annotations
      skip / error   → no output → Claude Code's normal dialog
```

`server.mjs` is the whole backend: plain `node:http`, no dependencies. Markdown is rendered with a vendored copy of [marked](https://github.com/markedjs/marked) (MIT), inlined into a single served page so it works offline.

## Uninstall

```bash
rm -rf ~/.claude/skills/plannotate ~/.claude/skills/plannotate-review
```

Then remove the `ExitPlanMode` entry from `hooks.PermissionRequest` in `~/.claude/settings.json`.

## License

MIT
