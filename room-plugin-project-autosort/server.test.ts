// Run: node --experimental-strip-types --test lib/sort.test.ts server.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { createFakePluginHost } from "@cloudroom-dev/plugin-sdk/testing";
import plugin, { isRevisionConflict } from "./server.ts";

type Thread = {
  id: string;
  projectId: string;
  status: string;
  hasPendingInteraction: boolean;
  lastActivityAt: number | null;
  updatedAt: number;
  createdAt: number;
  archivedAt: number | null;
  visibility: "visible" | "hidden";
};
type SetArgs = { key: string; value: string[]; expectedRevision: number };

const conflictError = () => Object.assign(new Error("stale revision"), { status: 409 });

function world(init: { order: string[]; threads?: Partial<Thread>[]; withSubscribe?: boolean; autoLift?: boolean }) {
  const state = {
    projects: [
      { id: "p_evo", name: "EvoTray", kind: "standard", createdAt: 1, updatedAt: 1 },
      { id: "p_room", name: "CloudroomWork", kind: "standard", createdAt: 2, updatedAt: 2 },
      { id: "p_idle", name: "Idle", kind: "standard", createdAt: 3, updatedAt: 3 },
    ],
    threads: (init.threads ?? []).map((t, i) => ({
      id: `t${i}`,
      projectId: "p_idle",
      status: "idle",
      hasPendingInteraction: false,
      lastActivityAt: null,
      updatedAt: 0,
      createdAt: 0,
      archivedAt: null,
      visibility: "visible",
      ...t,
    })),
    order: [...init.order],
    autoLift: init.autoLift === true,
    revision: 7,
    conflictsLeft: 0,
    failWith: null as Error | null,
    /** Simulates the user dragging between our read and our write: applied, then a 409. */
    dragOnNextSet: null as string[] | null,
    sets: [] as SetArgs[],
    callbacks: [] as Array<() => void>,
    unsubscribed: 0,
  };
  const sdk = {
    projects: { list: async () => state.projects },
    threads: { list: async () => state.threads },
    system: {
      uiPreferences: {
        list: async () => ({
          preferences: {
            "sidebar.sectionOrder": { value: [...state.order], revision: state.revision },
            ...(state.autoLift ? { "sidebar.autoLiftActiveProjects": { value: true, revision: 1 } } : {}),
          },
        }),
        set: async (args: SetArgs) => {
          state.sets.push(args);
          if (state.failWith) throw state.failWith;
          if (state.dragOnNextSet) {
            state.order = state.dragOnNextSet;
            state.dragOnNextSet = null;
            state.revision += 1;
            throw conflictError();
          }
          if (state.conflictsLeft > 0) {
            state.conflictsLeft -= 1;
            state.revision += 1; // another writer won the race
            throw conflictError();
          }
          if (args.expectedRevision !== state.revision) throw conflictError();
          state.order = [...args.value];
          state.revision += 1;
          return { key: args.key, value: args.value, revision: state.revision };
        },
      },
    },
    ...(init.withSubscribe === false
      ? {}
      : {
          subscribe: (args: { event: string; callback: () => void }) => {
            assert.equal(args.event, "thread:changed");
            state.callbacks.push(args.callback);
            return () => {
              state.unsubscribed += 1;
            };
          },
        }),
  };
  return Object.assign(state, { sdk });
}

async function load(w: ReturnType<typeof world>, settings: Record<string, string | number | boolean> = {}) {
  const { bb, harness } = createFakePluginHost({
    pluginId: "project-autosort",
    settings,
    sdk: w.sdk as never,
  });
  await plugin(bb);
  return harness;
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const RUNNING_ROOM: Partial<Thread>[] = [{ projectId: "p_room", status: "active", lastActivityAt: 500 }];
const UNSORTED = ["pinned", "project:p_evo", "project:p_room", "project:p_idle"];
const SORTED = ["pinned", "project:p_room", "project:p_evo", "project:p_idle"];

test("declares the six settings with the exact SDK shapes", async () => {
  const w = world({ order: SORTED });
  const h = await load(w);
  const d = h.registrations.settingsDescriptors as Record<string, Record<string, unknown>>;
  assert.deepEqual(Object.keys(d).sort(), [
    "debounceMs",
    "demoteCooldownSec",
    "enabled",
    "lockedTopProjects",
    "mode",
    "yieldOnManualDrag",
  ]);
  assert.equal(d.enabled.type, "boolean");
  assert.equal(d.enabled.default, true);
  assert.equal(d.mode.type, "select");
  assert.deepEqual(d.mode.options, ["running-first", "last-active", "last-created"]);
  assert.deepEqual(Object.keys(d.mode.experimental_optionLabels as object), ["running-first", "last-active", "last-created"]);
  assert.equal(d.mode.default, "running-first");
  assert.equal(d.lockedTopProjects.type, "string");
  assert.equal(d.debounceMs.type, "number");
  assert.equal(d.debounceMs.default, 1500);
  assert.equal(d.demoteCooldownSec.type, "number");
  assert.equal(d.demoteCooldownSec.default, 90);
  assert.equal(d.yieldOnManualDrag.type, "boolean");
  assert.equal(d.yieldOnManualDrag.default, true);
  assert.deepEqual([...h.registrations.rpcMethods].sort(), [
    "autosort_pause",
    "autosort_pin",
    "autosort_resume",
    "autosort_run",
    "autosort_status",
    "autosort_unpin",
  ]);
  await h.lifecycle.dispose();
});

test("autosort_run writes the new order once with the read revision and reports the ranking", async () => {
  const w = world({ order: UNSORTED, threads: RUNNING_ROOM });
  const h = await load(w);
  const r = (await h.callRpc("autosort_run", null)) as {
    changed: boolean;
    order: string[];
    projects: Array<{ id: string; name: string; runningCount: number; latestActivityAt: number }>;
  };
  assert.equal(r.changed, true);
  assert.deepEqual(r.order, SORTED);
  assert.deepEqual(r.projects[0], { id: "p_room", name: "CloudroomWork", runningCount: 1, latestActivityAt: 500 });
  assert.equal(w.sets.length, 1);
  assert.deepEqual(w.sets[0], { key: "sidebar.sectionOrder", value: SORTED, expectedRevision: 7 });
  const threadArgs = h.sdk.callsTo("threads.list")[0]?.[0] as Record<string, unknown>;
  assert.equal(threadArgs.archived, false);
  assert.equal(threadArgs.includeHidden, false);
  assert.equal(threadArgs.limit, 500);

  const s = (await h.callRpc("autosort_status", null)) as { lastOrder: string[]; lastSortedAt: number | null };
  assert.deepEqual(s.lastOrder, SORTED);
  assert.equal(typeof s.lastSortedAt, "number");
  await h.lifecycle.dispose();
});

test("no write when the order is already current", async () => {
  const w = world({ order: SORTED, threads: RUNNING_ROOM });
  const h = await load(w);
  const r = (await h.callRpc("autosort_run", null)) as { changed: boolean; order: string[] };
  assert.equal(r.changed, false);
  assert.deepEqual(r.order, SORTED);
  assert.equal(w.sets.length, 0, "uiPreferences.set must not be called");
  await h.lifecycle.dispose();
});

test("a revision conflict re-reads preferences and retries exactly once", async () => {
  const w = world({ order: UNSORTED, threads: RUNNING_ROOM });
  w.conflictsLeft = 1;
  const h = await load(w);
  const r = (await h.callRpc("autosort_run", null)) as { changed: boolean };
  assert.equal(r.changed, true);
  assert.equal(w.sets.length, 2);
  assert.equal(w.sets[0].expectedRevision, 7);
  assert.equal(w.sets[1].expectedRevision, 8, "retry uses the freshly read revision");
  assert.equal(h.sdk.callsTo("system.uiPreferences.list").length, 2);
  assert.deepEqual(w.order, SORTED);
  await h.lifecycle.dispose();
});

test("a second conflict or a non-conflict error is surfaced, not retried forever", async () => {
  const w = world({ order: UNSORTED, threads: RUNNING_ROOM });
  w.conflictsLeft = 5;
  const h = await load(w);
  await assert.rejects(h.callRpc("autosort_run", null));
  assert.equal(w.sets.length, 2, "one retry only");

  w.conflictsLeft = 0;
  w.failWith = new Error("server unavailable");
  w.sets.length = 0;
  await assert.rejects(h.callRpc("autosort_run", null));
  assert.equal(w.sets.length, 1, "non-conflict errors are not retried");
  await h.lifecycle.dispose();
});

test("isRevisionConflict recognises 409/conflict shapes and rejects others", () => {
  assert.equal(isRevisionConflict({ status: 409 }), true);
  assert.equal(isRevisionConflict({ statusCode: 409 }), true);
  assert.equal(isRevisionConflict(new Error("Request failed (409): revision mismatch")), true);
  assert.equal(isRevisionConflict({ code: "PREFERENCE_CONFLICT" }), true);
  assert.equal(isRevisionConflict(new Error("ECONNREFUSED")), false);
  assert.equal(isRevisionConflict({ status: 500 }), false);
  assert.equal(isRevisionConflict(null), false);
  assert.equal(isRevisionConflict("409"), false);
});

test("pause/resume persist in KV, resume sorts once, and status reflects the state", async () => {
  const w = world({ order: UNSORTED, threads: RUNNING_ROOM });
  const h = await load(w);
  assert.deepEqual(await h.callRpc("autosort_pause", null), { paused: true });
  const paused = (await h.callRpc("autosort_status", null)) as Record<string, unknown>;
  assert.equal(paused.active, false);
  assert.equal(paused.paused, true);
  assert.equal(paused.enabled, true);

  // Pause survives a reload; enabled setting is untouched.
  const reloaded = await h.lifecycle.reload(plugin);
  const after = (await reloaded.harness.callRpc("autosort_status", null)) as Record<string, unknown>;
  assert.equal(after.paused, true);
  assert.equal(after.enabled, true);

  assert.deepEqual(await reloaded.harness.callRpc("autosort_resume", null), { paused: false, changed: true });
  assert.deepEqual(w.order, SORTED);
  assert.deepEqual(await reloaded.harness.callRpc("autosort_resume", null), { paused: false, changed: false });
  await reloaded.harness.lifecycle.dispose();
});

test("thread:changed events are debounced and coalesced into one sort", async () => {
  const w = world({ order: UNSORTED, threads: RUNNING_ROOM });
  const h = await load(w, { debounceMs: 20 });
  assert.equal(w.callbacks.length, 1);
  for (let i = 0; i < 5; i += 1) w.callbacks[0]();
  assert.equal(w.sets.length, 0, "nothing written before the debounce elapses");
  await sleep(120);
  assert.equal(w.sets.length, 1);
  assert.equal(h.sdk.callsTo("system.uiPreferences.list").length, 1, "five events → one read+sort");
  assert.deepEqual(w.order, SORTED);
  await h.lifecycle.dispose();
});

test("startup sync runs once ~500ms after load when active", async () => {
  const w = world({ order: UNSORTED, threads: RUNNING_ROOM });
  const h = await load(w);
  await sleep(200);
  assert.equal(w.sets.length, 0);
  await sleep(500);
  assert.equal(w.sets.length, 1);
  assert.deepEqual(w.order, SORTED);
  await h.lifecycle.dispose();
});

test("paused or disabled: events do not sort, but `now` still does", async () => {
  const w = world({ order: UNSORTED, threads: RUNNING_ROOM });
  const h = await load(w, { debounceMs: 5, enabled: false });
  w.callbacks[0]();
  await sleep(700);
  assert.equal(w.sets.length, 0, "disabled: no startup or event sort");

  await h.setSettings({ enabled: true });
  await h.callRpc("autosort_pause", null);
  w.callbacks[0]();
  await sleep(60);
  assert.equal(w.sets.length, 0, "paused: no event sort");

  const now = await h.runCli(["now", "--json"]);
  assert.equal(now.exitCode, 0);
  assert.equal(JSON.parse(String(now.stdout)).changed, true);
  assert.equal(w.sets.length, 1);
  await h.lifecycle.dispose();
});

test("settings changes re-sync with the new mode and locked projects", async () => {
  const w = world({ order: SORTED, threads: RUNNING_ROOM });
  const h = await load(w, { debounceMs: 10 });
  await h.setSettings({ lockedTopProjects: "idle, EVOTRAY" });
  await sleep(80);
  assert.deepEqual(w.order, ["pinned", "project:p_idle", "project:p_evo", "project:p_room"]);
  const s = (await h.callRpc("autosort_status", null)) as { lockedTop: string[] };
  assert.deepEqual(s.lockedTop, ["idle", "evotray"]);
  await h.lifecycle.dispose();
});

test("concurrent runs are serialized and never write with a stale revision", async () => {
  const w = world({ order: UNSORTED, threads: RUNNING_ROOM });
  const h = await load(w);
  const results = (await Promise.all([1, 2, 3].map(() => h.callRpc("autosort_run", null)))) as Array<{ changed: boolean }>;
  assert.deepEqual(results.map((r) => r.changed), [true, false, false]);
  assert.equal(w.sets.length, 1);
  await h.lifecycle.dispose();
});

test("CLI status/now/pause/resume, --json, and bounded usage errors", async () => {
  const w = world({ order: UNSORTED, threads: RUNNING_ROOM });
  const h = await load(w);

  const status = await h.runCli(["status"]);
  assert.equal(status.exitCode, 0);
  assert.match(String(status.stdout), /Project Autosort: active \(mode running-first\)/);
  const statusJson = JSON.parse(String((await h.runCli(["status", "--json"])).stdout));
  assert.equal(statusJson.active, true);

  const now = await h.runCli(["now"]);
  assert.equal(now.exitCode, 0);
  assert.match(String(now.stdout), /^Sidebar reordered\.\n1\. CloudroomWork  running=1/);

  const pause = await h.runCli(["pause", "--json"]);
  assert.deepEqual(JSON.parse(String(pause.stdout)), { paused: true });
  assert.match(String((await h.runCli(["status"])).stdout), /paused/);

  const resume = await h.runCli(["resume", "--json"]);
  assert.deepEqual(JSON.parse(String(resume.stdout)), { paused: false, changed: false });

  const help = await h.runCli([]);
  assert.equal(help.exitCode, 0);
  assert.match(String(help.stdout), /room-cli project-autosort now/);

  const huge = "x".repeat(10_000);
  for (const argv of [[huge], ["status", huge], ["now", "extra"]]) {
    const bad = await h.runCli(argv);
    assert.equal(bad.exitCode, 1);
    assert.ok(!String(bad.stderr).includes(huge), "unknown input is never echoed");
    assert.ok(String(bad.stderr).length < 400);
  }
  await h.lifecycle.dispose();
});

test("RPC rejects non-null input", async () => {
  const w = world({ order: SORTED });
  const h = await load(w);
  await assert.rejects(h.callRpc("autosort_run", { force: true }));
  await assert.rejects(h.callRpc("autosort_status", "x"));
  await h.lifecycle.dispose();
});

test("loads without a subscribe implementation and unsubscribes on dispose", async () => {
  const bare = world({ order: SORTED, withSubscribe: false });
  const h1 = await load(bare);
  assert.ok(h1.logEntries.some((e) => e.level === "warn" && e.message.includes("thread:changed")));
  assert.equal(((await h1.callRpc("autosort_run", null)) as { changed: boolean }).changed, false);
  await h1.lifecycle.dispose();

  const w = world({ order: UNSORTED, threads: RUNNING_ROOM });
  const h2 = await load(w, { debounceMs: 5 });
  await h2.lifecycle.dispose();
  assert.equal(w.unsubscribed, 1);
  w.callbacks[0](); // late event after dispose
  await sleep(700);
  assert.equal(w.sets.length, 0, "no timers survive dispose");
});

const signals = (h: { realtimeSignals: readonly unknown[] }) =>
  h.realtimeSignals.filter((s) => JSON.stringify(s).includes("autosort-changed")).length;
const DRAGGED = ["pinned", "project:p_idle", "project:p_room", "project:p_evo"];
/** Distinct activity so ties never fall back to the (dragged) sidebar position: room runs, evo idle at 100, idle never. */
const RANKED: Partial<Thread>[] = [...RUNNING_ROOM, { projectId: "p_evo", status: "idle", lastActivityAt: 100 }];

test("manual drag: the next automatic sync pauses with manual-reorder and leaves the user's order alone", async () => {
  const w = world({ order: UNSORTED, threads: RANKED });
  const h = await load(w, { debounceMs: 5 });
  await h.callRpc("autosort_run", null); // baseline: room, evo, idle
  const writes = w.sets.length;
  const before = signals(h);
  w.order = [...DRAGGED];
  w.revision += 1;
  w.callbacks[0]();
  await sleep(60);
  assert.equal(w.sets.length, writes, "the drag is never overwritten");
  assert.deepEqual(w.order, DRAGGED);
  const s = (await h.callRpc("autosort_status", null)) as Record<string, unknown>;
  assert.equal(s.paused, true);
  assert.equal(s.active, false);
  assert.equal(s.pausedReason, "manual-reorder");
  assert.ok(h.logEntries.some((e) => e.message.includes("paused: manual project drag detected")));
  assert.ok(signals(h) > before, "autosort-changed published on yield");

  w.callbacks[0]();
  await sleep(40);
  assert.equal(w.sets.length, writes, "stays paused on later events");
  assert.match(String((await h.runCli(["status"])).stdout), /paused \(manual drag\)/);

  // Paused state and reason survive a reload.
  const reloaded = await h.lifecycle.reload(plugin);
  const after = (await reloaded.harness.callRpc("autosort_status", null)) as Record<string, unknown>;
  assert.equal(after.pausedReason, "manual-reorder");

  // Resume clears the reason, sorts, and the new order becomes the baseline.
  assert.deepEqual(await reloaded.harness.callRpc("autosort_resume", null), { paused: false, changed: true });
  assert.deepEqual(w.order, SORTED);
  const resumed = (await reloaded.harness.callRpc("autosort_status", null)) as Record<string, unknown>;
  assert.equal(resumed.pausedReason, null);
  assert.equal(resumed.active, true);
  await reloaded.harness.lifecycle.dispose();
});

test("`now` after a manual-drag pause sorts once, keeps it paused, and reports reason user", async () => {
  const w = world({ order: UNSORTED, threads: RANKED });
  const h = await load(w, { debounceMs: 5 });
  await h.callRpc("autosort_run", null);
  w.order = [...DRAGGED];
  w.callbacks[0]();
  await sleep(40);
  const r = (await h.callRpc("autosort_run", null)) as { changed: boolean };
  assert.equal(r.changed, true);
  assert.deepEqual(w.order, SORTED);
  const s = (await h.callRpc("autosort_status", null)) as Record<string, unknown>;
  assert.equal(s.paused, true);
  assert.equal(s.pausedReason, "user");
  await h.lifecycle.dispose();
});

test("membership-only changes (project hidden or added) never count as a manual drag", async () => {
  const w = world({ order: UNSORTED, threads: RANKED });
  const h = await load(w, { debounceMs: 5 });
  await h.callRpc("autosort_run", null);
  // p_evo hidden: gone from projects and from the order.
  w.projects = w.projects.filter((p) => p.id !== "p_evo");
  w.order = ["pinned", "project:p_room", "project:p_idle"];
  w.callbacks[0]();
  await sleep(40);
  // A new project appears at the top of the sidebar.
  w.projects.push({ id: "p_new", name: "New", kind: "standard", createdAt: 4, updatedAt: 4 });
  w.order = ["pinned", "project:p_new", "project:p_room", "project:p_idle"];
  w.callbacks[0]();
  await sleep(40);
  const s = (await h.callRpc("autosort_status", null)) as Record<string, unknown>;
  assert.equal(s.paused, false);
  assert.equal(s.pausedReason, null);
  assert.deepEqual(w.order, ["pinned", "project:p_room", "project:p_new", "project:p_idle"], "still auto-sorting");
  await h.lifecycle.dispose();
});

test("a drag that lands between our read and write (409) is re-checked and yielded to, not overwritten", async () => {
  const w = world({ order: UNSORTED, threads: RUNNING_ROOM });
  const h = await load(w, { debounceMs: 5 });
  await h.callRpc("autosort_run", null);
  const writes = w.sets.length;
  w.threads.push({ ...w.threads[0], id: "t_idle", projectId: "p_idle", status: "active", lastActivityAt: 900 });
  w.dragOnNextSet = ["pinned", "project:p_evo", "project:p_room", "project:p_idle"];
  w.callbacks[0]();
  await sleep(60);
  assert.equal(w.sets.length, writes + 1, "one attempt, then yield instead of the retry");
  assert.deepEqual(w.order, ["pinned", "project:p_evo", "project:p_room", "project:p_idle"]);
  const s = (await h.callRpc("autosort_status", null)) as Record<string, unknown>;
  assert.equal(s.pausedReason, "manual-reorder");
  await h.lifecycle.dispose();
});

test("yieldOnManualDrag=false keeps overwriting a manual drag", async () => {
  const w = world({ order: UNSORTED, threads: RANKED });
  const h = await load(w, { debounceMs: 5, yieldOnManualDrag: false });
  await h.callRpc("autosort_run", null);
  w.order = [...DRAGGED];
  w.callbacks[0]();
  await sleep(40);
  assert.deepEqual(w.order, SORTED);
  assert.equal(((await h.callRpc("autosort_status", null)) as Record<string, unknown>).paused, false);
  await h.lifecycle.dispose();
});

test("demote cooldown: a finished project is held from the moment it finishes, then the expiry timer re-sorts it down", async () => {
  const w = world({
    order: UNSORTED,
    threads: [
      { projectId: "p_evo", status: "active", lastActivityAt: 10 },
      { projectId: "p_room", status: "idle", lastActivityAt: 900 },
    ],
  });
  const h = await load(w, { debounceMs: 5, demoteCooldownSec: 1 });
  await h.callRpc("autosort_run", null);
  assert.deepEqual(w.order, UNSORTED, "evo runs: evo, room, idle");
  await sleep(1100); // evo has now run for longer than the cooldown

  w.threads[0].status = "idle";
  w.callbacks[0]();
  await sleep(60);
  assert.deepEqual(w.order, UNSORTED, "held: the cooldown starts when it finishes, not when it started");
  const held = (await h.callRpc("autosort_status", null)) as Record<string, unknown>;
  assert.equal(held.heldCount, 1);
  assert.equal(held.demoteCooldownSec, 1);

  await sleep(1100); // no thread events: only the expiry timer can re-sort
  assert.deepEqual(w.order, ["pinned", "project:p_room", "project:p_evo", "project:p_idle"], "demoted after expiry");
  assert.equal(((await h.callRpc("autosort_status", null)) as Record<string, unknown>).heldCount, 0);
  await h.lifecycle.dispose();
});

test("demoteCooldownSec=0 demotes immediately and the setting is clamped to 0..600", async () => {
  const w = world({ order: UNSORTED, threads: [{ projectId: "p_evo", status: "active", lastActivityAt: 10 }, { projectId: "p_room", lastActivityAt: 900 }] });
  const h = await load(w, { debounceMs: 5, demoteCooldownSec: 0 });
  await h.callRpc("autosort_run", null);
  w.threads[0].status = "idle";
  w.callbacks[0]();
  await sleep(40);
  assert.deepEqual(w.order, ["pinned", "project:p_room", "project:p_evo", "project:p_idle"]);
  await h.setSettings({ demoteCooldownSec: 99_999 });
  assert.equal(((await h.callRpc("autosort_status", null)) as Record<string, unknown>).demoteCooldownSec, 600);
  await h.setSettings({ demoteCooldownSec: -5 });
  assert.equal(((await h.callRpc("autosort_status", null)) as Record<string, unknown>).demoteCooldownSec, 0);
  await h.lifecycle.dispose();
});

test("autosort_pin / autosort_unpin: persist, publish, re-sort, and merge with lockedTopProjects", async () => {
  const w = world({ order: SORTED, threads: RUNNING_ROOM });
  const h = await load(w, { debounceMs: 5, lockedTopProjects: "evotray" });
  const before = signals(h);
  assert.deepEqual(await h.callRpc("autosort_pin", { projectId: "p_idle" }), { pinnedProjectIds: ["p_idle"], changed: true });
  assert.ok(signals(h) > before, "publish on pin");
  assert.deepEqual(await h.callRpc("autosort_pin", { projectId: "p_idle" }), { pinnedProjectIds: ["p_idle"], changed: false });
  await sleep(40);
  assert.deepEqual(w.order, ["pinned", "project:p_idle", "project:p_evo", "project:p_room"], "KV pin first, then setting");
  const s = (await h.callRpc("autosort_status", null)) as { pinnedProjectIds: string[]; lockedTop: string[] };
  assert.deepEqual(s.pinnedProjectIds, ["p_idle"]);
  assert.deepEqual(s.lockedTop, ["evotray"]);

  const reloaded = await h.lifecycle.reload(plugin);
  const r2 = reloaded.harness;
  const mid = signals(r2);
  assert.deepEqual(await r2.callRpc("autosort_unpin", { projectId: "p_idle" }), { pinnedProjectIds: [], changed: true });
  assert.ok(signals(r2) > mid, "publish on unpin");
  assert.deepEqual(await r2.callRpc("autosort_unpin", { projectId: "p_idle" }), { pinnedProjectIds: [], changed: false });
  await sleep(40);
  assert.deepEqual(w.order, ["pinned", "project:p_evo", "project:p_room", "project:p_idle"]);

  await assert.rejects(r2.callRpc("autosort_pin", { projectId: "p_ghost" }), /unknown projectId/);
  for (const bad of [{ projectId: "" }, { projectId: "a b" }, { projectId: "x".repeat(129) }, { projectId: "p_idle", extra: 1 }, null, { projectId: 5 }]) {
    await assert.rejects(r2.callRpc("autosort_pin", bad), `rejects ${JSON.stringify(bad).slice(0, 40)}`);
  }
  await r2.lifecycle.dispose();
});

test("pin while paused stores the pin but does not sort", async () => {
  const w = world({ order: SORTED, threads: RUNNING_ROOM });
  const h = await load(w, { debounceMs: 5 });
  await h.callRpc("autosort_pause", null);
  await h.callRpc("autosort_pin", { projectId: "p_idle" });
  await sleep(40);
  assert.deepEqual(w.order, SORTED);
  assert.equal(w.sets.length, 0);
  await h.lifecycle.dispose();
});

test("CLI pin/unpin with --json, unknown and malformed ids are bounded errors", async () => {
  const w = world({ order: SORTED, threads: RUNNING_ROOM });
  const h = await load(w);
  const pin = await h.runCli(["pin", "p_evo", "--json"]);
  assert.equal(pin.exitCode, 0);
  assert.deepEqual(JSON.parse(String(pin.stdout)), { pinnedProjectIds: ["p_evo"], changed: true });
  assert.match(String((await h.runCli(["status"])).stdout), /Pinned to top: p_evo/);
  const unpin = await h.runCli(["unpin", "p_evo"]);
  assert.equal(unpin.exitCode, 0);
  assert.match(String(unpin.stdout), /^Unpinned\. Pinned to top: none/);

  const unknown = await h.runCli(["pin", "p_ghost"]);
  assert.equal(unknown.exitCode, 1);
  assert.equal(unknown.stderr, "Unknown project id.");
  const huge = "x".repeat(10_000);
  for (const argv of [["pin"], ["pin", huge], ["pin", "a b"], ["unpin", "p_evo", "extra"]]) {
    const bad = await h.runCli(argv);
    assert.equal(bad.exitCode, 1);
    assert.ok(!String(bad.stderr).includes(huge));
    assert.ok(String(bad.stderr).length < 600);
  }
  assert.match(String((await h.runCli([])).stdout), /project-autosort pin <projectId>/);
  await h.lifecycle.dispose();
});

test("pause/resume/sort publish autosort-changed; status reports the v0.2 fields", async () => {
  const w = world({ order: UNSORTED, threads: RUNNING_ROOM });
  const h = await load(w);
  let n = signals(h);
  await h.callRpc("autosort_pause", null);
  assert.ok(signals(h) > n, "pause");
  n = signals(h);
  await h.callRpc("autosort_resume", null);
  assert.ok(signals(h) > n, "resume");
  n = signals(h);
  await h.callRpc("autosort_run", null);
  assert.ok(signals(h) > n, "sort");
  const s = (await h.callRpc("autosort_status", null)) as Record<string, unknown>;
  assert.deepEqual(Object.keys(s).sort(), [
    "active", "autoLiftConflict", "demoteCooldownSec", "enabled", "heldCount", "lastOrder", "lastSortedAt", "lockedTop",
    "mode", "paused", "pausedReason", "pinnedProjectIds", "yieldOnManualDrag",
  ]);
  assert.equal(s.yieldOnManualDrag, true);
  assert.equal(s.autoLiftConflict, false);
  assert.equal(s.demoteCooldownSec, 90);
  await h.lifecycle.dispose();
});

test("Cloudroom autoLiftActiveProjects: active lift does not falsely pause, idle manual drag to top still pauses", async () => {
  const w = world({ order: UNSORTED, threads: RANKED, autoLift: true });
  const h = await load(w, { debounceMs: 5 });
  await h.callRpc("autosort_run", null); // baseline: room, evo, idle

  // Cloudroom's built-in auto-lift moves p_evo to index 0 when the user starts/sends in p_evo.
  w.threads.push({
    id: "t_evo_active",
    projectId: "p_evo",
    status: "active",
    hasPendingInteraction: false,
    lastActivityAt: Date.now() + 1_000,
    updatedAt: Date.now() + 1_000,
    createdAt: Date.now() + 1_000,
    archivedAt: null,
    visibility: "visible",
  });
  w.order = ["pinned", "project:p_evo", "project:p_room", "project:p_idle"];
  w.revision += 1;
  w.callbacks[0]();
  await sleep(60);

  const s = (await h.callRpc("autosort_status", null)) as Record<string, unknown>;
  assert.equal(s.paused, false, "auto-lift of an active project must not trigger manual-drag pause");
  assert.equal(s.pausedReason, null);
  assert.equal(s.autoLiftConflict, true);
  assert.deepEqual(w.order, ["pinned", "project:p_evo", "project:p_room", "project:p_idle"], "autosort keeps maintaining the full ranked order");
  assert.ok(h.logEntries.some((e) => e.level === "warn" && e.message.includes("Auto-lift active projects")));
  assert.match(String((await h.runCli(["status"])).stdout), /Auto-lift active projects/);

  // Dragging an IDLE project (p_idle, no active or newly updated threads) to the top by hand STILL pauses and is preserved.
  const idleDraggedTop = ["pinned", "project:p_idle", "project:p_evo", "project:p_room"];
  w.order = [...idleDraggedTop];
  w.revision += 1;
  w.callbacks[0]();
  await sleep(60);
  const afterIdleTopDrag = (await h.callRpc("autosort_status", null)) as Record<string, unknown>;
  assert.equal(afterIdleTopDrag.paused, true, "manual drag of an idle project to index 0 must still pause");
  assert.equal(afterIdleTopDrag.pausedReason, "manual-reorder");
  assert.deepEqual(w.order, idleDraggedTop, "user's manual drag of idle project to top is preserved");

  // Clearing Cloudroom's autoLift clears the conflict flag immediately in status.
  w.autoLift = false;
  const cleared = (await h.callRpc("autosort_status", null)) as Record<string, unknown>;
  assert.equal(cleared.autoLiftConflict, false);
  await h.lifecycle.dispose();
});
