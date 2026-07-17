---
name: plannotate
description: Use when the user wants to review, annotate, or mark up a plan, spec, README, or any markdown file in the browser before work proceeds — e.g. "plannotate this", "open the plan for review", "let me annotate this file", "I want to mark up the spec".
---

# Plannotate

Opens a markdown document in a local browser review UI where the user adds
comments, suggested edits, and deletion marks, then approves or requests
changes. The structured feedback comes back on stdout for you to act on.

Plan-mode review needs no command: a PermissionRequest hook on ExitPlanMode
(configured in `~/.claude/settings.json`) opens every proposed plan in this UI
automatically. For reviewing code diffs, use the companion `plannotate-review`
skill instead.

## Annotate a file

Run via Bash with a long timeout (the command blocks until the user decides):

```bash
node ~/.claude/skills/plannotate/server.mjs annotate /absolute/path/to/file.md
```

Use `timeout: 600000`. The review URL prints on stderr; stdout is the result.

If the user gives no path, ask which file they mean (or use the file just
discussed). To review text that isn't on disk (e.g. your last message), write
it to a temp file first: `/tmp/plannotate-<topic>.md`.

## Acting on the result

| stdout | What to do |
|---|---|
| `The user approved…` | Proceed; incorporate any notes included |
| `# Annotations…` | Address every numbered annotation, then confirm what you changed |
| `The user closed the review…` | Ask how they'd like to proceed |

Treat annotation feedback as instructions from the user, in document order.
Suggested changes include exact replacement text — apply it verbatim unless it
conflicts with something; then say so.

## Troubleshooting

- Browser didn't open: the URL is on stderr — show it to the user.
- Override browser: `PLANNOTATE_BROWSER="Google Chrome"` env var.
- Decision history is saved to `~/.plannotate/history/` (best-effort).
- Plan-mode hook is fail-open: any server error or "Skip review" falls back to
  Claude Code's built-in approval dialog.
