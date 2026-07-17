# Plannotate — design doc (2026-07-17)

A global, zero-dependency reimplementation of plannotator's core loop for Claude Code,
with a redesigned review UI. Lives at `~/.claude/skills/plannotate/`.

## Scope

**In:** plan-mode review (ExitPlanMode PermissionRequest hook → browser UI → decision),
`/plannotate <file|url-less markdown>` annotation of any markdown file, decision history
snapshots in `~/.plannotate/history/`.

**Out (vs plannotator):** code/diff review, PR fetching, sharing/multiplayer, other
agents (Codex/Gemini/etc.), VS Code/Obsidian integrations. Claude Code only.

## Architecture

```
ExitPlanMode → PermissionRequest hook (matcher: ExitPlanMode)
  → node ~/.claude/skills/plannotate/server.mjs hook   (stdin: hook event JSON)
  → serves ui.html on 127.0.0.1:<random port>, opens browser
  → user annotates → POST /api/decision
  → stdout: {"hookSpecificOutput":{"hookEventName":"PermissionRequest","decision":{...}}}
```

- **Approve** → `behavior:"allow"`, `updatedInput` echoes `tool_input` (required ≥2.1.199
  or the allow is silently dropped for ExitPlanMode).
- **Approve with notes** → allow, with `updatedInput.plan = plan + "## Implementation
  notes from review" + feedback` so the notes travel inside the approved plan.
- **Request changes** → `behavior:"deny"`, message = "YOUR PLAN WAS NOT APPROVED…" +
  serialized annotations (plannotator-compatible prompt shape).
- **Dismiss / any server error** → exit 0, no stdout → Claude Code falls back to its
  built-in approval dialog. Fail-open by design; the hook can never brick plan mode.

`server.mjs annotate <file>` prints feedback markdown to stdout for the skill flow
(approved → "The user approved."; annotated → structured feedback).

## Files

- `SKILL.md` — user-invocable skill instructions.
- `server.mjs` — single-file Node ≥18 server, no npm deps.
- `ui.html` — single-file UI; server injects `window.__PLANNOTATE__` payload and inlines
  `vendor/marked.min.js` (offline-capable).
- `vendor/marked.min.js` — vendored marked v12 (MIT).

## UI/UX (the "better than plannotator" part)

- Editorial three-zone layout: outline sidebar (TOC with per-section annotation dots) ·
  document column (~70ch measure, careful type scale) · annotation rail (Google-Docs-style
  cards aligned to their highlights, click-to-scroll both ways).
- Select text → floating toolbar: **Comment · Suggest edit · Delete**. Suggestion cards
  get a replacement textarea; deletions render strikethrough in the doc.
- Sticky footer bar: overall-notes field + **Request changes** / **Approve** (label
  switches to "Approve with notes" when annotations exist), annotation count badge.
- Keyboard: `a` approve, `r` request changes, `⌘/Ctrl+Enter` submit annotation, `Esc`
  cancel, `t` theme, `?` help overlay.
- Dark/light: follows `prefers-color-scheme`, toggle persisted in a cookie (ports vary
  per session, so localStorage won't persist — same reason plannotator uses cookies).
- Post-decision confirmation screen with summary of what was sent; attempts window.close().
- Meta header: plan title, project dir, timestamp, word count/reading time.

## Feedback serialization (browser builds it, server wraps it)

```
## Annotations (3)

1. **Comment** on:
   > selected text…
   comment body

2. **Suggested change**
   > selected text…
   Replace with:
   > replacement text

3. **Delete**
   > selected text…
   reason (optional)

## Overall notes
…
```
