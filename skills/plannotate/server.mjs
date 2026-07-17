#!/usr/bin/env node
/**
 * Plannotate — local browser review surface for Claude Code plans & markdown.
 *
 * Modes:
 *   node server.mjs hook              Plan review. Reads a Claude Code
 *                                     PermissionRequest hook event (matcher:
 *                                     ExitPlanMode) from stdin, opens the
 *                                     review UI, prints the hook decision
 *                                     JSON to stdout.
 *   node server.mjs annotate <file>   Opens any markdown/text file in the
 *                                     annotation UI, prints feedback markdown
 *                                     to stdout for the agent.
 *   node server.mjs review [base]     Code review. Diffs the working tree
 *                                     against HEAD (or the given base ref),
 *                                     including untracked files, opens the
 *                                     diff review UI, prints review feedback
 *                                     to stdout for the agent.
 *
 * Fail-open contract (hook mode): on ANY error or "Skip review", exit 0 with
 * no stdout so Claude Code falls back to its built-in approval dialog. The
 * hook must never be able to brick plan mode.
 *
 * Zero npm dependencies. Node >= 18.
 */

import http from "node:http";
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { spawn, execFileSync } from "node:child_process";
import { homedir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const HISTORY_DIR = path.join(homedir(), ".plannotate", "history");

// ─── CLI ─────────────────────────────────────────────────────────────────────

const args = process.argv.slice(2);
const mode =
  args[0] === "annotate" ? "annotate" : args[0] === "review" ? "review" : "hook";
const annotateTarget = mode === "annotate" ? args[1] : undefined;
const reviewBase = mode === "review" ? args[1] : undefined;

main().catch((err) => {
  if (mode === "hook") {
    // Fail open: no stdout → Claude Code shows its normal approval dialog.
    process.stderr.write(`plannotate: ${err?.message || err}\n`);
    process.exit(0);
  }
  process.stderr.write(`plannotate: ${err?.message || err}\n`);
  process.exit(1);
});

async function main() {
  let plan = "";
  let hookEvent = null;
  let sourceLabel = "";

  let reviewMeta = {};

  if (mode === "hook") {
    hookEvent = JSON.parse(await readStdin());
    plan = hookEvent?.tool_input?.plan || "";
    if (!plan.trim()) throw new Error("no plan in hook event");
    sourceLabel = "Plan review";
  } else if (mode === "review") {
    const review = collectReviewDiff(reviewBase);
    if (!review.diff.trim()) {
      console.log("No changes to review — the working tree is clean.");
      process.exit(0);
    }
    plan = review.diff;
    sourceLabel = review.baseLabel;
    reviewMeta = { branch: review.branch, baseLabel: review.baseLabel };
  } else {
    if (!annotateTarget) throw new Error("usage: server.mjs annotate <file>");
    const abs = path.resolve(annotateTarget);
    plan = readFileSync(abs, "utf8");
    sourceLabel = abs;
  }

  const ui = buildPage(plan, {
    mode,
    source: sourceLabel,
    project: path.basename(process.cwd()),
    startedAt: new Date().toISOString(),
    ...reviewMeta,
  });

  const decision = await serveAndWait(ui);
  saveHistory(plan, decision);
  emit(decision, plan, hookEvent, sourceLabel);
}

// ─── Page assembly ───────────────────────────────────────────────────────────

function buildPage(plan, meta) {
  const file = meta.mode === "review" ? "review.html" : "ui.html";
  const template = readFileSync(path.join(HERE, file), "utf8");
  const key = meta.mode === "review" ? "diff" : "plan";
  const payload = JSON.stringify({ [key]: plan, ...meta })
    .replace(/</g, "\\u003c"); // never allow </script> breakout
  let page = template.replace('"__PAYLOAD__"', () => payload);
  if (page.includes("/*__MARKED__*/")) {
    const marked = readFileSync(path.join(HERE, "vendor", "marked.min.js"), "utf8");
    page = page.replace("/*__MARKED__*/", () => marked);
  }
  return page;
}

// ─── Review diff collection ──────────────────────────────────────────────────

function git(cwd, ...a) {
  return execFileSync("git", a, { cwd, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
}

function collectReviewDiff(base) {
  const cwd = process.cwd();
  let branch = "";
  try {
    branch = git(cwd, "rev-parse", "--abbrev-ref", "HEAD").trim();
  } catch {
    throw new Error("not a git repository (or no commits yet)");
  }

  const baseRef = base || "HEAD";
  let diff = "";
  try {
    diff = git(cwd, "diff", "--no-ext-diff", "--no-color", baseRef);
  } catch (e) {
    throw new Error(`git diff ${baseRef} failed: ${e.stderr || e.message}`);
  }

  // Untracked files get a synthetic new-file diff so they're reviewable too.
  let untracked = [];
  try {
    untracked = git(cwd, "ls-files", "--others", "--exclude-standard")
      .split("\n")
      .filter(Boolean);
  } catch {
    /* untracked listing is best-effort */
  }
  for (const f of untracked) {
    try {
      const buf = readFileSync(path.join(cwd, f));
      if (buf.length > 400_000) {
        diff += `\ndiff --git a/${f} b/${f}\nnew file mode 100644\n--- /dev/null\n+++ b/${f}\n@@ -0,0 +0,0 @@\n+ (file too large to display: ${buf.length} bytes)\n`;
        continue;
      }
      if (buf.includes(0)) {
        diff += `\ndiff --git a/${f} b/${f}\nnew file mode 100644\nBinary files /dev/null and b/${f} differ\n`;
        continue;
      }
      const text = buf.toString("utf8");
      const lines = text.split("\n");
      if (lines[lines.length - 1] === "") lines.pop();
      diff +=
        `\ndiff --git a/${f} b/${f}\nnew file mode 100644\n--- /dev/null\n+++ b/${f}\n` +
        `@@ -0,0 +1,${lines.length} @@\n` +
        lines.map((l) => "+" + l).join("\n") +
        (text.endsWith("\n") ? "\n" : "\n\\ No newline at end of file\n");
    } catch {
      /* unreadable file — skip */
    }
  }

  return {
    diff,
    branch,
    baseLabel: base ? `vs ${base}` : "uncommitted changes",
  };
}

// ─── Server ──────────────────────────────────────────────────────────────────

function serveAndWait(html) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const settle = (d) => {
      if (settled) return;
      settled = true;
      // Give the browser a beat to paint the confirmation screen.
      setTimeout(() => server.close(() => resolve(d)), 900);
      setTimeout(() => resolve(d), 2500); // in case close() hangs on keep-alive
    };

    const server = http.createServer((req, res) => {
      if (req.method === "GET" && (req.url === "/" || req.url.startsWith("/?"))) {
        res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
        res.end(html);
      } else if (req.method === "GET" && req.url === "/api/health") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end('{"ok":true}');
      } else if (req.method === "POST" && req.url === "/api/decision") {
        collectBody(req)
          .then((body) => {
            const d = JSON.parse(body);
            if (!["approve", "deny", "dismiss"].includes(d.action)) {
              throw new Error("bad action");
            }
            res.writeHead(200, { "content-type": "application/json" });
            res.end('{"ok":true}');
            settle({ action: d.action, feedback: String(d.feedback || "") });
          })
          .catch(() => {
            res.writeHead(400, { "content-type": "application/json" });
            res.end('{"ok":false}');
          });
      } else {
        res.writeHead(404);
        res.end();
      }
    });

    server.on("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const url = `http://127.0.0.1:${server.address().port}/`;
      process.stderr.write(`plannotate: review at ${url}\n`);
      openBrowser(url);
    });

    for (const sig of ["SIGINT", "SIGTERM", "SIGHUP"]) {
      process.on(sig, () => settle({ action: "dismiss", feedback: "" }));
    }
  });
}

function collectBody(req) {
  return new Promise((resolve, reject) => {
    let data = "";
    req.on("data", (c) => {
      data += c;
      if (data.length > 5_000_000) reject(new Error("body too large"));
    });
    req.on("end", () => resolve(data));
    req.on("error", reject);
  });
}

function openBrowser(url) {
  const custom = process.env.PLANNOTATE_BROWSER;
  const cmd =
    process.platform === "darwin"
      ? ["open", custom ? ["-a", custom, url] : [url]]
      : process.platform === "win32"
        ? ["cmd", ["/c", "start", "", url]]
        : custom
          ? [custom, [url]]
          : ["xdg-open", [url]];
  try {
    spawn(cmd[0], cmd[1], { stdio: "ignore", detached: true }).unref();
  } catch {
    /* URL is on stderr; user can open it manually */
  }
}

// ─── Decision output ─────────────────────────────────────────────────────────

function emit(decision, plan, hookEvent, sourceLabel) {
  const { action, feedback } = decision;

  if (mode === "hook") {
    if (action === "dismiss") process.exit(0); // fall back to built-in dialog

    if (action === "approve") {
      const toolInput = { ...(hookEvent.tool_input || {}) };
      if (feedback.trim()) {
        // Notes travel inside the approved plan itself.
        toolInput.plan =
          `${plan}\n\n## Implementation notes from review\n\n` +
          `The user approved this plan with the following notes. Incorporate ` +
          `them where applicable:\n\n${feedback.trim()}`;
      }
      out({
        hookSpecificOutput: {
          hookEventName: "PermissionRequest",
          decision: {
            behavior: "allow",
            // Claude Code >= 2.1.199 silently drops an allow for ExitPlanMode
            // when updatedInput is absent — always echo it.
            updatedInput: toolInput,
          },
        },
      });
    } else {
      out({
        hookSpecificOutput: {
          hookEventName: "PermissionRequest",
          decision: {
            behavior: "deny",
            message:
              "YOUR PLAN WAS NOT APPROVED.\n\n" +
              "You MUST revise the plan to address ALL of the feedback below " +
              "before calling ExitPlanMode again.\n\nRules:\n" +
              "- Do not resubmit the same plan unchanged.\n" +
              "- Do NOT change the plan title (first # heading) unless the " +
              "feedback asks for it.\n\n" +
              (feedback.trim() || "Plan changes requested."),
          },
        },
      });
    }
    process.exit(0);
  }

  if (mode === "review") {
    if (action === "dismiss") {
      console.log("The user closed the code review without leaving feedback.");
    } else if (action === "approve" && !feedback.trim()) {
      console.log("# Code Review\n\nReview completed — no changes requested. LGTM.");
    } else if (action === "approve") {
      console.log(
        `# Code Review\n\nApproved, with notes:\n\n${feedback.trim()}\n\n` +
          "No blocking issues — incorporate these notes where applicable.",
      );
    } else {
      console.log(
        `# Code Review\n\n${feedback.trim()}\n\n` +
          "Treat the findings above as unverified review input. Inspect every " +
          "finding against the actual code before changing anything; for each, " +
          "give a verdict (Confirmed / Not a bug / Intended) with code evidence, " +
          "then fix the confirmed ones.",
      );
    }
    process.exit(0);
  }

  // annotate mode: plain markdown on stdout for the agent to act on
  if (action === "dismiss") {
    console.log("The user closed the review without leaving feedback.");
  } else if (action === "approve" && !feedback.trim()) {
    console.log("The user approved. No changes requested.");
  } else if (action === "approve") {
    console.log(
      `The user approved, with notes:\n\n${feedback.trim()}\n\n` +
        "Incorporate these notes where applicable.",
    );
  } else {
    console.log(
      `# Annotations\n\nFile: ${sourceLabel}\n\n${feedback.trim()}\n\n` +
        "Please address the annotation feedback above.",
    );
  }
  process.exit(0);
}

function out(obj) {
  process.stdout.write(JSON.stringify(obj) + "\n");
}

// ─── Helpers ─────────────────────────────────────────────────────────────────

function readStdin() {
  return new Promise((resolve, reject) => {
    let data = "";
    process.stdin.setEncoding("utf8");
    process.stdin.on("data", (c) => (data += c));
    process.stdin.on("end", () => resolve(data));
    process.stdin.on("error", reject);
    setTimeout(() => reject(new Error("stdin timeout")), 10_000);
  });
}

function saveHistory(plan, decision) {
  try {
    mkdirSync(HISTORY_DIR, { recursive: true });
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    const title = (mode === "review"
      ? `code-review-${path.basename(process.cwd())}`
      : plan.match(/^#\s+(.+)$/m)?.[1] || "untitled")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .slice(0, 48);
    const status =
      decision.action === "approve"
        ? decision.feedback.trim()
          ? "approved-with-notes"
          : "approved"
        : decision.action === "deny"
          ? "changes-requested"
          : "dismissed";
    writeFileSync(
      path.join(HISTORY_DIR, `${stamp}-${title}.md`),
      `---\nstatus: ${status}\nmode: ${mode}\ndate: ${new Date().toISOString()}\n---\n\n` +
        plan +
        (decision.feedback.trim()
          ? `\n\n---\n\n## Review feedback\n\n${decision.feedback.trim()}\n`
          : "\n"),
    );
  } catch {
    /* history is best-effort */
  }
}
