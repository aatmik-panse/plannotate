---
name: plannotate-review
description: Use when the user wants to review code changes, a diff, or uncommitted work in the browser — e.g. "plannotate review", "review my diff", "let me review the changes before you commit", "open a code review".
---

# Plannotate Review

Opens the working tree's changes (vs HEAD, including untracked files) in a
local browser diff viewer. The user comments on lines, optionally suggests
replacements, then approves or requests changes. Structured feedback comes
back on stdout for you to act on.

## Run

From the repository root, via Bash with a long timeout (blocks until the user
decides):

```bash
node ~/.claude/skills/plannotate/server.mjs review            # vs HEAD
node ~/.claude/skills/plannotate/server.mjs review main       # vs a base ref
```

Use `timeout: 600000`. The review URL prints on stderr; stdout is the result.
If stdout says the working tree is clean, tell the user there's nothing to
review.

## Acting on the result

| stdout | What to do |
|---|---|
| `Review completed — no changes requested. LGTM.` | Proceed (commit, PR, etc. if that was the flow) |
| `Approved, with notes…` | Proceed; incorporate the notes |
| `# Code Review` + comments | For each finding: verify against the code, give a verdict (Confirmed / Not a bug / Intended) with evidence, then fix the confirmed ones |
| `The user closed the code review…` | Ask how they'd like to proceed |

Comments reference `file:line` on the new side of the diff (or note "removed
line" for deletions). Suggested replacements are exact line substitutions —
apply verbatim unless they conflict with something; then say so.

## Troubleshooting

- Browser didn't open: the URL is on stderr — show it to the user.
- Override browser: `PLANNOTATE_BROWSER="Google Chrome"` env var.
- Review snapshots are saved to `~/.plannotate/history/`.
