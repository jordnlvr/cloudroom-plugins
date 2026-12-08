import assert from "node:assert/strict";
import { test } from "node:test";
import {
  compareActivityThreads, extractCrewHeadline, extractCrewSummary, formatCrewStatus, formatDuration, formatElapsed,
  formatModel, formatProvider, formatRelativeTime, formatThreadStatus, formatTrigger, isActiveCrewRun, isCompletedOneShot,
  isLiveSubagent, isScheduledSoon, loopScope, mapCrewProviderToCloudroomId, parseAutoOpenMode, redactIds, rememberAutoOpenedThread,
  shouldAutoOpenPanel, summarizeFleet, type ThreadStatus,
} from "./format.ts";

test("formats known providers and normalizes other provider and model names", () => {
  const cases = [
    ["acp-antigravity", "Antigravity"], ["claude-code", "Claude Code"],
    ["codex", "Codex"], ["pi", "Pi"], ["acp-test-provider", "Test Provider"],
  ];
  for (const [id, label] of cases) assert.equal(formatProvider(id), label);
  const models = {
    "openai/gpt-6.2-sol": "GPT-6.2 Sol",
    "gpt-4o-mini": "GPT-4o Mini",
    "claude-opus-5-5": "Opus 5.5",
    "claude-sonnet-5-5": "Sonnet 5.5",
    "claude-fable-5-2": "Fable 5.2",
    "anthropic/claude-sonnet-4-5-20250929": "Sonnet 4.5",
    "gemini-4-neon": "Gemini 4 Neon",
  };
  for (const [model, label] of Object.entries(models)) assert.equal(formatModel(model), label);
});

test("maps Crew providers to Cloudroom icon IDs and normalizes an unknown provider", () => {
  const providers = {
    " OpenAI ": "codex", anthropic: "claude-code", google: "acp-antigravity", XAI: "acp-grok",
    " Other-Provider ": "other-provider",
  };
  for (const [provider, id] of Object.entries(providers)) assert.equal(mapCrewProviderToCloudroomId(provider), id);
});

test("formats Crew state, completed outcome, and duration without inventing missing times", () => {
  for (const state of ["running", "queued", "done", "failed", "stopped", "canceled", "lost"]) {
    assert.equal(formatCrewStatus(state), state[0].toUpperCase() + state.slice(1));
    assert.equal(isActiveCrewRun({ state }), ["running", "queued"].includes(state));
  }
  assert.equal(formatCrewStatus("done", "partial"), "Partial");
  assert.equal(formatCrewStatus("done", "blocked"), "Blocked");
  assert.equal(formatCrewStatus("running", "partial"), "Running");
  assert.equal(formatCrewStatus("succeeded"), "Done");
  for (const state of ["starting", "stopping"]) assert.equal(isActiveCrewRun({ state }), true);
  assert.equal(formatDuration((14 * 60 + 20) * 1_000), "14m 20s");
  assert.equal(formatDuration(42_999), "42s");
  assert.equal(formatDuration(3_661_000), "1h 1m 1s");
  assert.equal(formatDuration(0), "0s");
  assert.equal(formatDuration(null), null);
  assert.equal(formatDuration(-1), null);
});

test("extracts an explicit headline from the task while discarding role and directory boilerplate", () => {
  const task = ["You are **Rex**, a reviewer.", "## Crew assignment for Rex", "### Target Directory",
    "`C:/work`", "# Task: **Review** `thr_child` in v0.3.0. Verify the diff."].join("\n");
  const headline = extractCrewHeadline(task, "Rex");
  assert.equal(headline, "Review in v0.3.0.");
  assert.equal(extractCrewSummary(task, headline), "Verify the diff.");
  assert.equal(extractCrewHeadline("# Task\n## **Ship** the [new UI](https://example.com).", "Rex"), "Ship the new UI.");
  assert.equal(extractCrewHeadline("Use #42 in the C# example", "Rex"), "Use #42 in the C# example");
  assert.equal(extractCrewHeadline(null, "Rex"), "Rex");
  assert.equal(extractCrewHeadline("You are **Rex**.\nTarget Directory: C:/work", "Rex"), "Rex");
});

test("caps headlines and redacted summaries and omits duplicate details", () => {
  const title = "Review " + "x".repeat(100);
  const detail = "Compare 20261207-110000-builder, 2bcfee16-baa1-4aa1-aaa0-bbbaacccdddd, and 123456789. " + "x".repeat(200);
  const task = [title, "**" + detail + "**"].join("\n");
  const headline = extractCrewHeadline(task, "Rex");
  const summary = extractCrewSummary(task, headline);
  assert.equal(headline, title.slice(0, 90));
  assert.ok(summary);
  assert.ok(summary.startsWith("Compare. x"));
  assert.doesNotMatch(summary, /\[reference\]|\d{9}|2bcfee16|builder/);
  assert.equal(summary.length, 160);
  assert.equal(extractCrewSummary("# Fix the panel\n**Fix the panel.**", "Fix the panel"), null);
  assert.equal(extractCrewSummary(undefined, "Fix the panel"), null);
});

test("formats thread statuses and gives pending input precedence", () => {
  const cases: Record<ThreadStatus, string> = {
    active: "Running", starting: "Starting", stopping: "Stopping",
    idle: "Idle", error: "Failed", pending: "Queued",
  };
  for (const status of Object.keys(cases) as ThreadStatus[]) {
    assert.equal(formatThreadStatus(status), cases[status]);
    assert.equal(formatThreadStatus(status, true), "Needs input");
  }
});

test("formats past, future, and recent timestamps and preserves missing times", () => {
  const now = Date.parse("2026-12-07T17:45:00Z");
  assert.equal(formatRelativeTime(now - 9_999, now), "just now");
  assert.equal(formatRelativeTime(now - 4 * 60_000, now), "4m ago");
  assert.equal(formatRelativeTime(new Date(now + 12 * 60_000).toISOString(), now), "in 12m");
  assert.equal(formatRelativeTime(now - 2 * 3_600_000, now), "2h ago");
  assert.equal(formatRelativeTime("invalid", now), null);
  assert.equal(formatRelativeTime(null, now), null);
});

test("elapsed advances one second and preserves unknown timestamps", () => {
  const start = Date.parse("2026-12-07T17:45:00Z");
  assert.equal(formatElapsed(start, start + 59_999), "59s");
  assert.equal(formatElapsed(new Date(start).toISOString(), start + 60_999), "1m 0s");
  assert.equal(formatElapsed(start, start - 1), "0s");
  assert.equal(formatElapsed(null, start), null);
  assert.equal(formatElapsed("invalid", start), null);
});

test("orders open input requests before live threads and sorts recent history by update", () => {
  const thread = { projectId: "A", archivedAt: null, hasPendingInteraction: false, status: "idle" as ThreadStatus };
  const input = { ...thread, hasPendingInteraction: true, updatedAt: 1 };
  const queued = { ...thread, status: "pending" as const, updatedAt: 2 };
  const running = { ...thread, status: "active" as const, updatedAt: 3 };
  const archived = { ...input, status: "active" as const, archivedAt: 10, updatedAt: 10 };
  const recent = { ...thread, updatedAt: 4 };
  assert.deepEqual([recent, queued, archived, input, running].sort(compareActivityThreads), [
    input, running, queued, archived, recent,
  ]);
  assert.deepEqual([input, running, queued, archived, recent].map(isLiveSubagent), [true, true, true, false, false]);
});

test("fleet counts input separately and deduplicates projects across active sources", () => {
  const thread = { projectId: "A", archivedAt: null, hasPendingInteraction: false, status: "active" as ThreadStatus };
  const threads = [
    thread, { ...thread, projectId: "B", hasPendingInteraction: true },
    { ...thread, projectId: "archived", archivedAt: 1 }, { ...thread, projectId: "idle", status: "idle" as const },
  ];
  const workers = [
    { projectId: "B", state: "queued" }, { projectId: null, state: "running" }, { projectId: "done", state: "done" },
  ];
  const loops = [
    { projectId: "A", enabled: true, lastRunStatus: "succeeded" },
    { projectId: "C", enabled: false, lastRunStatus: "running" },
    { projectId: "paused", enabled: false, lastRunStatus: "succeeded" },
  ];
  assert.deepEqual(summarizeFleet(threads, workers, loops), {
    runningCount: 4, needsInputCount: 1, activeLoopsCount: 2, activeProjectCount: 3,
  });
  assert.deepEqual(summarizeFleet([], [], []), {
    runningCount: 0, needsInputCount: 0, activeLoopsCount: 0, activeProjectCount: 0,
  });
});

test("matches all three thread references independently", () => {
  const threadId = "thr_current";
  const base = { execution: { targetThreadId: "thr_other" }, createdByThreadId: null, lastRunThreadId: null };
  assert.equal(loopScope(base, threadId), "project");
  assert.equal(loopScope({}, threadId), "project");
  assert.equal(loopScope({ ...base, execution: { targetThreadId: threadId } }, threadId), "thread");
  assert.equal(loopScope({ ...base, createdByThreadId: threadId }, threadId), "thread");
  assert.equal(loopScope({ ...base, lastRunThreadId: threadId }, threadId), "thread");
});

test("classifies a one-shot as completed only after a run and when disabled", () => {
  const wake = { trigger: { triggerType: "once" }, enabled: false, runCount: 1 };
  assert.equal(isCompletedOneShot(wake), true);
  assert.equal(isCompletedOneShot({ ...wake, enabled: true }), false);
  assert.equal(isCompletedOneShot({ ...wake, runCount: 0 }), false);
  assert.equal(isCompletedOneShot({ ...wake, trigger: { triggerType: "schedule" } }), false);
  assert.equal(isCompletedOneShot({ ...wake, trigger: null }), false);
});

test("checks the fallback polling boundary and rejects disabled or unscheduled loops", () => {
  const now = Date.parse("2026-12-07T17:45:00Z");
  const nextRunAt = now + 300_000;
  assert.equal(isScheduledSoon({ enabled: true, nextRunAt }, now), true);
  assert.equal(isScheduledSoon({ enabled: true, nextRunAt: nextRunAt + 1 }, now), false);
  assert.equal(isScheduledSoon({ enabled: false, nextRunAt }, now), false);
  assert.equal(isScheduledSoon({ enabled: true, nextRunAt: null }, now), false);
});

test("labels triggers and hides opaque references appearing in human-facing fields", () => {
  assert.equal(formatTrigger({ triggerType: "schedule", cron: "0 7-21/2 * * *" }), "Schedule · 0 7-21/2 * * *");
  assert.equal(formatTrigger({ triggerType: "interval", intervalSeconds: 120 }), "Every 2m");
  assert.equal(formatTrigger({ triggerType: "once" }), "One-shot wake");
  assert.equal(formatTrigger({ triggerType: "webhook" }), "Webhook");
  assert.equal(redactIds("Thread thr_child followed auto_loop in proj_local."),
    "Thread followed in.");
});

test("strips parenthesized run-id suffixes and hides bare run IDs in labels", () => {
  assert.equal(redactIds("Wake: Check Canvas (20261207-135321)"), "Wake: Check Canvas");
  assert.equal(redactIds("Wake: Check Canvas (20261207-1353"), "Wake: Check Canvas");
  assert.equal(redactIds("Review (20261207-135300-canvas-designer) pass 2"), "Review pass 2");
  assert.equal(redactIds("Follow up on 20261207-135300-canvas-designer now"), "Follow up on now");
  assert.equal(redactIds("Release (2026) notes, build 20261207"), "Release (2026) notes, build 20261207");
});

test("drops opaque IDs from labels without leaving placeholders or dangling punctuation", () => {
  const cases = {
    "Wake: Check Craftsman run 20261207-171726-interface-craftsman": "Wake: Check Craftsman run",
    "Wake: Check Canvas (20261207-1353...)": "Wake: Check Canvas",
    "Review thr_child in v0.3.0.": "Review in v0.3.0.",
    "Open auto_nightly, then proj_local": "Open, then",
    "Inspect 2bcfee16-baa1-4aa1-aaa0-bbbaacccdddd in sidebar": "Inspect in sidebar",
    "Compare 20261207-110000-builder, 2bcfee16-baa1-4aa1-aaa0-bbbaacccdddd, and thr_child.": "Compare.",
    "Compare (thr_child), (proj_local), and (auto_loop).": "Compare.",
    "Review build 42:": "Review build 42:",
  };
  for (const [input, expected] of Object.entries(cases)) {
    const output = redactIds(input);
    assert.equal(output, expected);
    assert.doesNotMatch(output, /\[reference\]|\s{2}|\s[.,;:!?]/);
  }
  assert.equal(extractCrewHeadline("Wake: Check Craftsman run 20261207-171726-interface-craftsman", "Rex"),
    "Wake: Check Craftsman run");
  assert.equal(extractCrewHeadline("Check runs abc, 123456789 or 2bcfee16-baa1-4aa1-aaa0-bbbaacccdddd.", "Rex"),
    "Check runs abc.");
});

test("parses the auto-open setting and falls back to off", () => {
  assert.equal(parseAutoOpenMode("always"), "always");
  assert.equal(parseAutoOpenMode("active"), "active");
  for (const value of ["off", undefined, null, "", "ALWAYS", 1, {}]) assert.equal(parseAutoOpenMode(value), "off");
});

test("auto-opens only on desktop, once per thread, and only when the mode allows it", () => {
  const base = { isCompactViewport: false, alreadyOpened: false };
  for (const activeCount of [0, 1]) {
    assert.equal(shouldAutoOpenPanel({ ...base, mode: "off", activeCount }), false);
    assert.equal(shouldAutoOpenPanel({ ...base, mode: "always", activeCount }), true);
    assert.equal(shouldAutoOpenPanel({ ...base, mode: "active", activeCount }), activeCount > 0);
    for (const mode of ["always", "active"] as const) {
      assert.equal(shouldAutoOpenPanel({ ...base, mode, activeCount, isCompactViewport: true }), false);
      assert.equal(shouldAutoOpenPanel({ ...base, mode, activeCount, alreadyOpened: true }), false);
    }
  }
});

test("remembers auto-opened threads as a deduped bounded list", () => {
  assert.deepEqual(rememberAutoOpenedThread([], "a"), ["a"]);
  assert.deepEqual(rememberAutoOpenedThread(["a", "b", "c"], "a"), ["b", "c", "a"]);
  assert.deepEqual(rememberAutoOpenedThread(["a", "b", "c"], "d", 3), ["b", "c", "d"]);
  assert.deepEqual(rememberAutoOpenedThread(["a"], "b", 0), []);
  const full = Array.from({ length: 500 }, (_, index) => "t" + index);
  const next = rememberAutoOpenedThread(full, "new");
  assert.equal(next.length, 500);
  assert.equal(next.at(-1), "new");
  assert.equal(next.includes("t0"), false);
  assert.deepEqual(full.slice(0, 2), ["t0", "t1"]);
});
