import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { createFakePluginHost, makeThreadResponse } from "@cloudroom-dev/plugin-sdk/testing";
import plugin, { registerDispatch } from "./server.ts";
import { changedTopic, dispatchSlip, dispatchState } from "./lib/schemas.ts";

const thread = makeThreadResponse({ id: "thr_context", projectId: "proj_context",
  title: "Release review thr_private", archivedAt: null, deletedAt: null });
const project = { name: "Release desk proj_xrqgijwi5d" };
const context = { threadId: thread.id, projectId: thread.projectId };
const interaction = {
  id: "interaction_1", createdAt: 0, threadId: thread.id, turnId: null, status: "pending",
  statusReason: null, resolvedAt: null, resolution: null,
  origin: { kind: "plugin", pluginId: "forms", rendererId: "form" },
  payload: { kind: "plugin", title: "Choose a draft thr_private", data: null },
} as const;

function fixture(t: TestContext, { wakeIntervalMs = 30_000, failMetadata = false, projectGate = Promise.resolve() } = {}) {
  let now = 10_000;
  const sdk = {
    threads: {
      get: async () => thread,
      getPluginMetadata: async ({ threadId }: { threadId: string }) =>
        threadId === "thr_scan" ? { workflowScan: { stage: "finding" } } : {},
    },
    projects: { get: async () => {
      await projectGate;
      if (failMetadata) throw new Error("Unavailable");
      return project;
    } },
  };
  const { bb, harness: h } = createFakePluginHost({ pluginId: "dispatch", sdk });
  registerDispatch(bb, { clock: () => now, wakeIntervalMs });
  t.after(() => h.lifecycle.dispose());
  const send = async (input: Record<string, unknown>) =>
    dispatchSlip.parse((await h.callRpc("dispatch_send", input) as { slip: unknown }).slip);
  const state = async () => dispatchState.parse(await h.callRpc("dispatch_state", null));
  const signals = () => h.realtimeSignals.filter(({ channel }) => channel === changedTopic).length;
  return { h, send, state, signals, advance(ms: number) { now += ms; return now; } };
}

test("RPCs persist JSON-safe metadata, publish on mutations, and validate strict inputs", async (t) => {
  const { h, send, state, advance, signals } = fixture(t);
  const slip = await send({ title: "Review thr_private", ...context, kind: "input" });
  assert.equal(slip.title, "Review");
  assert.equal(slip.threadTitle, "Release review");
  assert.equal(slip.projectName, "Release desk");
  assert.deepEqual((await state()).active, [slip]);
  assert.deepEqual(await h.callRpc("dispatch_snooze", { id: slip.id, minutes: 1 }),
    { ok: true, snoozedUntil: slip.createdAt + 60_000 });
  assert.equal((await state()).snoozedCount, 1);
  assert.deepEqual(await h.callRpc("dispatch_watch", { threadId: thread.id, watch: true }),
    { ok: true, watched: true, watchedThreads: [thread.id] });
  const now = advance(1000);
  assert.deepEqual(await h.callRpc("dispatch_mute", { minutes: 10 }), { ok: true, mutedUntil: now + 600_000 });
  assert.deepEqual(await h.callRpc("dispatch_ack", { id: slip.serial }), { ok: true, cleared: 1 });
  assert.equal((await state()).history[0].acknowledgedAt, now);
  assert.deepEqual(await h.callRpc("dispatch_snooze", { id: slip.id, minutes: 1 }), { ok: false, snoozedUntil: null });
  assert.equal(signals(), 5);
  for (const [method, input] of [
    ["dispatch_state", {}], ["dispatch_send", { title: " ", unknown: true }],
    ["dispatch_send", { title: "a".repeat(121) }], ["dispatch_send", { title: "Safe", threadId: "with spaces" }],
    ["dispatch_ack", {}], ["dispatch_ack", { id: slip.serial, all: true }],
    ["dispatch_watch", { threadId: thread.id, watch: "true" }],
    ["dispatch_mute", { minutes: -1 }], ["dispatch_snooze", { id: slip.id, minutes: 1441 }],
  ] as const) await assert.rejects(h.callRpc(method, input), method);
  assert.equal(signals(), 5);
});

test("dedupe refreshes kind and source, and thread.active clears stale input and failure slips", async (t) => {
  const { h, send, state } = fixture(t);
  await send({ title: "Checking publish", kind: "info", source: "Loop", dedupeKey: "pub-1" });
  const updated = await send({ title: "Publish failed", kind: "error", source: "Store Loop", dedupeKey: "pub-1" });
  assert.equal(updated.kind, "error");
  assert.equal(updated.source, "Store Loop");

  await h.emitThreadEvent("interaction.pending", { thread, interaction });
  await h.emitThreadEvent("thread.failed", { thread, error: "503 overloaded" });
  assert.equal((await state()).active.filter((s) => s.threadId === thread.id).length, 2);

  await h.emitThreadEvent("thread.active", { thread });
  assert.equal((await state()).active.filter((s) => s.threadId === thread.id).length, 0);
});

test("input and failure lifecycle events dedupe and avoid copying provider error internals", async (t) => {
  const { h, state, signals, advance } = fixture(t);
  assert.deepEqual((await h.emitThreadEvent("interaction.pending", { thread, interaction })).errors, []);
  const first = (await state()).active[0];
  assert.equal(first.kind, "input");
  assert.equal(first.body, "Choose a draft");
  advance(1);
  await h.emitThreadEvent("interaction.pending", { thread, interaction });
  await h.emitThreadEvent("thread.failed", { thread, error: "429\n at thr_private" });
  await h.emitThreadEvent("thread.failed", { thread, error: "429\n at thr_private" });
  const slips = (await state()).active;
  assert.equal(slips.length, 2);
  assert.equal(slips.find(({ kind }) => kind === "input")?.id, first.id);
  assert.equal(slips.find(({ kind }) => kind === "error")?.body, "The provider rate limit was reached.");
  assert.equal(signals(), 4);
});

test("watched completion is one-shot and takes precedence over loop completion", async (t) => {
  const { h, state } = fixture(t);
  const loop = { ...thread, originPluginId: "automations" };
  await h.callRpc("dispatch_watch", { threadId: thread.id, watch: true });
  await h.emitThreadEvent("thread.idle", { thread: loop, lastAssistantText: "## Shipped [draft](https://example.com)" });
  const after = await state();
  assert.deepEqual(after.watchedThreads, []);
  assert.equal(after.active[0].source, "Watched thread");
  assert.equal(after.active[0].body, "Shipped draft");
  await h.emitThreadEvent("thread.idle", { thread: { ...thread, id: "thr_loop", originPluginId: "automations" },
    lastAssistantText: null });
  await h.emitThreadEvent("thread.idle", { thread: { ...thread, id: "thr_other", originPluginId: "some-plugin" },
    lastAssistantText: "No alert" });
  await h.emitThreadEvent("thread.idle", { thread, lastAssistantText: "No repeat" });
  assert.deepEqual((await state()).active.map(({ source }) => source), ["Loop finished", "Watched thread"]);
});

test("recognizes the Cloudroom v193 Cloud loop fallback and excludes workflow scans", async (t) => {
  const { h, state } = fixture(t);
  await h.emitThreadEvent("thread.idle", {
    thread: { ...thread, id: "thr_scan", originPluginId: "automations" }, lastAssistantText: "Scan",
  });
  await h.emitThreadEvent("thread.idle", {
    thread: { ...thread, id: "thr_cloud", executionTarget: "cloud", originPluginId: null, titleFallback: "Loop run" },
    lastAssistantText: "Cloud loop",
  });
  assert.deepEqual((await state()).active.map(({ source, body }) => [source, body]), [["Loop finished", "Cloud loop"]]);
});

test("settings, mute, and Cloud notification routing gate automatic slips", async (t) => {
  const { h, state, send } = fixture(t);
  const loop = { ...thread, originPluginId: "automations" };
  await h.callRpc("dispatch_watch", { threadId: thread.id, watch: true });
  await h.setSettings({ notifyOnInput: false, notifyOnError: false, notifyOnWatchedDone: false, notifyOnLoopThreads: false });
  await h.emitThreadEvent("interaction.pending", { thread, interaction });
  await h.emitThreadEvent("thread.failed", { thread, error: "Unauthorized" });
  await h.emitThreadEvent("thread.idle", { thread: loop, lastAssistantText: null });
  assert.equal((await state()).active.length, 0);
  await h.setSettings({ notifyOnInput: true, notifyOnError: true, notifyOnWatchedDone: true, notifyOnLoopThreads: true });
  await h.callRpc("dispatch_mute", { minutes: 5 });
  await h.emitThreadEvent("interaction.pending", { thread, interaction });
  await h.emitThreadEvent("thread.failed", { thread, error: "Unauthorized" });
  await h.emitThreadEvent("thread.idle", { thread: loop, lastAssistantText: null });
  assert.deepEqual((await state()).watchedThreads, [thread.id]);
  assert.equal((await state()).active.length, 0);
  await send({ title: "Explicit" });
  await h.callRpc("dispatch_mute", { minutes: 0 });
  await h.emitThreadEvent("thread.idle", { thread: loop, lastAssistantText: null, notify: false });
  await h.emitThreadEvent("thread.failed", { thread, error: null, notify: false });
  assert.deepEqual((await state()).active.map(({ title }) => title), ["Explicit"]);
});

test("archives and deletes clear watches and pending slips after an in-flight lifecycle lookup", async (t) => {
  let openGate = () => {};
  const projectGate = new Promise<void>((resolve) => { openGate = resolve; });
  const { h, state, send } = fixture(t, { projectGate });
  await h.callRpc("dispatch_watch", { threadId: thread.id, watch: true });
  const pending = h.emitThreadEvent("interaction.pending", { thread, interaction });
  const archived = h.emitThreadEvent("thread.archived", { thread: { ...thread, archivedAt: 10_000 } });
  openGate();
  await Promise.all([pending, archived]);
  const afterArchive = await state();
  assert.deepEqual(afterArchive.watchedThreads, []);
  assert.equal(afterArchive.history[0].kind, "input");
  assert.equal(afterArchive.active.length, 0);
  await h.callRpc("dispatch_watch", { threadId: thread.id, watch: true });
  const slip = await send({ title: "Review", ...context });
  await h.callRpc("dispatch_snooze", { id: slip.id, minutes: 1 });
  await h.emitThreadEvent("thread.deleted", { thread: { ...thread, deletedAt: 10_000 } });
  const afterDelete = await state();
  assert.deepEqual(afterDelete.watchedThreads, []);
  assert.equal(afterDelete.snoozedCount, 0);
  assert.ok(afterDelete.history.some(({ id }) => id === slip.id));
});

test("project lookup failures have null metadata while notifications still work", async (t) => {
  const { h, state } = fixture(t, { failMetadata: true });
  await h.emitThreadEvent("thread.failed", { thread, error: null });
  const slip = (await state()).active[0];
  assert.equal(slip.projectId, thread.projectId);
  assert.equal(slip.projectName, null);
});

test("CLI sends while muted with context defaults, lists without IDs, and clears by desk serial or all", async (t) => {
  const { h, state } = fixture(t);
  assert.equal((await h.runCli(["mute", "30m"], context)).exitCode, 0);
  const sent = await h.runCli(["send", "--title", "Ready thr_private", "--kind", "done", "--dedupe", "review", "--json"], context);
  assert.equal(sent.exitCode, 0, String(sent.stderr));
  const { serial } = JSON.parse(sent.stdout).slip;
  const { active } = await state();
  assert.equal(active[0].threadId, thread.id);
  assert.equal(active[0].projectId, thread.projectId);
  assert.equal(active[0].source, "CLI");
  assert.equal(active[0].title, "Ready");
  await h.runCli(["send", "--title", "Updated", "--dedupe", "review"], context);
  const listed = await h.runCli(["list", "--json"], context);
  assert.equal(listed.exitCode, 0);
  assert.doesNotMatch(listed.stdout, /thr_|proj_|dsp_/);
  assert.equal(JSON.parse(listed.stdout).active[0].title, "Updated");
  assert.equal((await h.runCli(["clear", serial], context)).exitCode, 0);
  assert.equal((await state()).active.length, 0);
  assert.match((await h.runCli(["list", "--all"], context)).stdout, /Recent history/);
  await h.runCli(["send", "--title", "Next"], context);
  assert.equal((await h.runCli(["clear", "--all", "--json"], context)).exitCode, 0);
  assert.equal((await state()).history.length, 2);
});

test("CLI watch, mute, and malformed arguments use declarative validation", async (t) => {
  const { h, state } = fixture(t);
  assert.equal((await h.runCli(["watch"], context)).exitCode, 0);
  assert.deepEqual((await state()).watchedThreads, [thread.id]);
  assert.equal((await h.runCli(["watch", "--off"], context)).exitCode, 0);
  assert.deepEqual((await state()).watchedThreads, []);
  const muted = await h.runCli(["mute", "1h", "--json"]);
  assert.equal(muted.exitCode, 0);
  assert.equal(JSON.parse(muted.stdout).mutedUntil, (await state()).now + 3_600_000);
  assert.equal((await h.runCli(["mute", "--off"])).exitCode, 0);
  assert.equal((await state()).mutedUntil, null);
  for (const args of [["send"], ["send", "--title", "x", "--kind", "other"], ["list", "--unknown"],
    ["clear"], ["clear", "D-001", "--all"], ["watch"], ["mute", "25h"], ["mute", "2h", "--off"]]) {
    const result = await h.runCli(args);
    assert.equal(result.exitCode, 1, args.join(" "));
    assert.ok(result.stderr.length > 0);
  }
});

test("dispatch_notify validates inputs, uses agent context, and returns a desk serial", async (t) => {
  const { h, state } = fixture(t);
  await h.callRpc("dispatch_mute", { minutes: 8 });
  const result = await h.callAgentTool("dispatch_notify", { title: "Check the result thr_private", kind: "input" }, context);
  const slip = (await state()).active[0];
  assert.equal(result, "Sent dispatch slip " + slip.serial + ".");
  assert.equal(slip.title, "Check the result");
  assert.equal(slip.source, "Agent");
  assert.equal(slip.threadId, thread.id);
  assert.equal(slip.projectId, thread.projectId);
  await assert.rejects(h.callAgentTool("dispatch_notify", { title: "Check", projectId: "proj_other" }, context));
  await assert.rejects(h.callAgentTool("dispatch_notify", { title: "Check" }, { ...context, signal: AbortSignal.abort() }));
  assert.equal((await state()).active.length, 1);
});

test("the wake timer refreshes clients when a snooze expires and stops on disposal", async (t) => {
  const { h, state, send, signals, advance } = fixture(t, { wakeIntervalMs: 5 });
  const slip = await send({ title: "Review" });
  await h.callRpc("dispatch_snooze", { id: slip.id, minutes: 1 });
  assert.equal((await state()).active.length, 0);
  const before = signals();
  advance(60_000);
  await delay(30);
  assert.equal(signals(), before + 1);
  assert.equal((await state()).active[0].id, slip.id);

  await h.callRpc("dispatch_snooze", { id: slip.id, minutes: 1 });
  const atDisposal = signals();
  await h.lifecycle.dispose();
  advance(60_000);
  await delay(30);
  assert.equal(signals(), atDisposal);
});

test("the default factory can reload and read the same persisted desk", async (t) => {
  const { h, send } = fixture(t);
  const slip = await send({ title: "Before reload" });
  const { harness } = await h.lifecycle.reload(plugin);
  t.after(() => harness.lifecycle.dispose());
  const result = dispatchState.parse(await harness.callRpc("dispatch_state", null));
  assert.deepEqual(result.active, [slip]);
});
