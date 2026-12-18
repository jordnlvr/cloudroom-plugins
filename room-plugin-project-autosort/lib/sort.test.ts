// Run: node --experimental-strip-types --test lib/sort.test.ts server.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  computeProjectOrder,
  detectManualReorder,
  isActiveStatus,
  isAutoLiftCandidate,
  mergePinnedList,
  singleLiftToTopId,
  updateActiveHoldMap,
  ordersEqual,
  parseLockedList,
  type ProjectSummary,
  type ThreadSummary,
} from "./sort.ts";

const P = (id: string, name = id.toUpperCase()): ProjectSummary => ({ id, name });
const T = (projectId: string, over: Partial<ThreadSummary> = {}): ThreadSummary => ({
  id: `${projectId}-${Math.random().toString(36).slice(2, 8)}`,
  projectId,
  status: "idle",
  ...over,
});
const order = (ids: string[]) => ids.map((id) => `project:${id}`);

test("parseLockedList splits commas and newlines, trims, lowercases and drops empties", () => {
  assert.deepEqual(parseLockedList(" EvoTray, proj_A\n\n cloudroomWork ,,\r\n"), ["evotray", "proj_a", "cloudroomwork"]);
  assert.deepEqual(parseLockedList(""), []);
  assert.deepEqual(parseLockedList(" , \n "), []);
});

test("isActiveStatus covers active/starting/stopping and pending interactions only", () => {
  for (const s of ["active", "starting", "stopping"]) assert.equal(isActiveStatus(s), true, s);
  for (const s of ["idle", "error", "pending", ""]) assert.equal(isActiveStatus(s), false, s);
  assert.equal(isActiveStatus("idle", true), true);
  assert.equal(isActiveStatus("idle", false), false);
});

test("ordersEqual is exact and order-sensitive", () => {
  assert.equal(ordersEqual(["a", "b"], ["a", "b"]), true);
  assert.equal(ordersEqual(["a", "b"], ["b", "a"]), false);
  assert.equal(ordersEqual(["a"], ["a", "a"]), false);
  assert.equal(ordersEqual([], []), true);
});

test("running-first: running projects lead, then by last activity; idle projects sink", () => {
  const projects = [P("idle_new"), P("run_old"), P("run_new"), P("idle_old")];
  const threads = [
    T("idle_new", { lastActivityAt: 900 }),
    T("run_old", { status: "active", lastActivityAt: 100 }),
    T("run_new", { status: "starting", lastActivityAt: 500 }),
    T("idle_old", { lastActivityAt: 50 }),
  ];
  const r = computeProjectOrder(projects, threads, { mode: "running-first", lockedTop: [] });
  assert.deepEqual(r.orderedProjectIds, ["run_new", "run_old", "idle_new", "idle_old"]);
  assert.equal(r.metrics.run_new.runningCount, 1);
  assert.equal(r.metrics.idle_new.runningCount, 0);
  assert.equal(r.metrics.idle_new.latestActivityAt, 900);
});

test("needs-input (hasPendingInteraction) and stopping count as running", () => {
  const projects = [P("a"), P("b"), P("c")];
  const threads = [
    T("a", { lastActivityAt: 999 }),
    T("b", { hasPendingInteraction: true, lastActivityAt: 1 }),
    T("c", { status: "stopping", lastActivityAt: 2 }),
  ];
  const r = computeProjectOrder(projects, threads, { mode: "running-first", lockedTop: [] });
  assert.deepEqual(r.orderedProjectIds, ["c", "b", "a"]);
  assert.equal(r.metrics.b.runningCount, 1);
});

test("last-active ignores running state; activity falls back lastActivityAt → updatedAt → createdAt", () => {
  const projects = [P("a"), P("b"), P("c"), P("d")];
  const threads = [
    T("a", { status: "active", lastActivityAt: 10 }),
    T("b", { lastActivityAt: null, updatedAt: 30 }),
    T("c", { createdAt: 20 }),
    T("c", { lastActivityAt: 5, createdAt: 1 }),
  ];
  const r = computeProjectOrder(projects, threads, { mode: "last-active", lockedTop: [] });
  assert.deepEqual(r.orderedProjectIds, ["b", "c", "a", "d"]);
  assert.equal(r.metrics.c.latestActivityAt, 20);
  assert.equal(r.metrics.d.latestActivityAt, 0);
  assert.equal(r.metrics.d.latestCreatedAt, 0);
});

test("last-created sorts by newest thread start, then activity", () => {
  const projects = [P("a"), P("b"), P("c")];
  const threads = [
    T("a", { createdAt: 100, lastActivityAt: 1000 }),
    T("b", { createdAt: 300, lastActivityAt: 310 }),
    T("c", { createdAt: 100, lastActivityAt: 2000 }),
  ];
  const r = computeProjectOrder(projects, threads, { mode: "last-created", lockedTop: [] });
  assert.deepEqual(r.orderedProjectIds, ["b", "c", "a"]);
  assert.equal(r.metrics.b.latestCreatedAt, 300);
});

test("lockedTop pins by name or id (case-insensitive) in the listed order, ahead of running projects", () => {
  const projects = [P("p1", "EvoTray"), P("p2", "CloudroomWork"), P("p3", "Busy"), P("p4", "Quiet")];
  const threads = [T("p3", { status: "active", lastActivityAt: 999 })];
  const lockedTop = parseLockedList("P4, evotray");
  const r = computeProjectOrder(projects, threads, { mode: "running-first", lockedTop });
  assert.deepEqual(r.orderedProjectIds, ["p4", "p1", "p3", "p2"]);
  assert.equal(r.metrics.p4.lockedIndex, 0);
  assert.equal(r.metrics.p1.lockedIndex, 1);
  assert.equal(r.metrics.p3.lockedIndex, -1);
});

test("archived and hidden threads are ignored; threads of unknown projects too", () => {
  const projects = [P("a"), P("b")];
  const threads = [
    T("a", { status: "active", archivedAt: 5, lastActivityAt: 9999 }),
    T("a", { status: "active", visibility: "hidden", lastActivityAt: 9999 }),
    T("b", { lastActivityAt: 10, visibility: "visible" }),
    T("ghost", { status: "active", lastActivityAt: 10_000 }),
  ];
  const r = computeProjectOrder(projects, threads, { mode: "running-first", lockedTop: [] });
  assert.deepEqual(r.orderedProjectIds, ["b", "a"]);
  assert.deepEqual(r.metrics.a, { runningCount: 0, latestActivityAt: 0, latestCreatedAt: 0, lockedIndex: -1 });
  assert.equal(Object.hasOwn(r.metrics, "ghost"), false);
});

test("nextSectionOrder keeps pinned, threads and custom sections anchored and refills project slots", () => {
  const projects = [P("a"), P("b"), P("c")];
  const threads = [T("c", { status: "active", lastActivityAt: 3 }), T("b", { lastActivityAt: 2 })];
  const current = ["pinned", "project:a", "custom:x", "project:b", "project:c", "threads"];
  const r = computeProjectOrder(projects, threads, { mode: "running-first", lockedTop: [], currentSectionOrder: current });
  assert.deepEqual(r.orderedProjectIds, ["c", "b", "a"]);
  assert.deepEqual(r.nextSectionOrder, ["pinned", "project:c", "custom:x", "project:b", "project:a", "threads"]);
});

test("stale hidden/deleted project ids are removed, duplicates dropped, unslotted projects appended after the last project", () => {
  const projects = [P("a"), P("b"), P("new")];
  const threads = [T("new", { status: "active", lastActivityAt: 1 })];
  const current = ["pinned", "project:gone", "project:a", "project:a", "project:b", "pinned", "threads"];
  const r = computeProjectOrder(projects, threads, { mode: "running-first", lockedTop: [], currentSectionOrder: current });
  assert.deepEqual(r.nextSectionOrder, ["pinned", "project:new", "project:a", "project:b", "threads"]);
  assert.equal(new Set(r.nextSectionOrder).size, r.nextSectionOrder.length, "no duplicates");
});

test("no project slots: projects go after pinned, before threads; empty order defaults to pinned first", () => {
  const projects = [P("a"), P("b")];
  const withSections = computeProjectOrder(projects, [], {
    mode: "last-active",
    lockedTop: [],
    currentSectionOrder: ["pinned", "threads"],
  });
  assert.deepEqual(withSections.nextSectionOrder, ["pinned", "project:a", "project:b", "threads"]);
  const onlyThreads = computeProjectOrder(projects, [], { mode: "last-active", lockedTop: [], currentSectionOrder: ["threads"] });
  assert.deepEqual(onlyThreads.nextSectionOrder, ["project:a", "project:b", "threads"]);
  const empty = computeProjectOrder(projects, [], { mode: "last-active", lockedTop: [] });
  assert.deepEqual(empty.nextSectionOrder, ["pinned", "project:a", "project:b"]);
});

test("ties keep the existing sidebar order, then fall back to name; result is stable across input order", () => {
  const projects = [P("x", "Zeta"), P("y", "Alpha"), P("z", "Mid")];
  const current = ["pinned", "project:z", "project:x"];
  const a = computeProjectOrder(projects, [], { mode: "running-first", lockedTop: [], currentSectionOrder: current });
  // z, x keep their sidebar positions; y has no slot so sorts after them.
  assert.deepEqual(a.orderedProjectIds, ["z", "x", "y"]);
  const b = computeProjectOrder([...projects].reverse(), [], { mode: "running-first", lockedTop: [], currentSectionOrder: current });
  assert.deepEqual(b.orderedProjectIds, a.orderedProjectIds);
  const byName = computeProjectOrder(projects, [], { mode: "last-active", lockedTop: [] });
  assert.deepEqual(byName.orderedProjectIds, ["y", "z", "x"], "Alpha, Mid, Zeta");
});

test("updateActiveHoldMap: running projects get now+cooldown, unexpired holds stay, expired drop, earliest idle expiry reported", () => {
  const m = (runningCount: number) => ({ runningCount, latestActivityAt: 0, latestCreatedAt: 0, lockedIndex: -1 });
  const metrics = { run: m(1), held: m(0), expired: m(0), late: m(0) };
  const prev = { held: 1_050, expired: 1_000, late: 1_080, gone: 1_020, bad: Number.NaN };
  const r = updateActiveHoldMap(prev, metrics, 1_000, 90);
  assert.deepEqual(r.next, { run: 1_090, held: 1_050, late: 1_080, gone: 1_020 });
  assert.equal(r.nextExpiryAt, 1_020, "earliest non-running hold");
  // A lowered cooldown caps old holds at now + cooldown.
  assert.deepEqual(updateActiveHoldMap({ held: 5_000 }, metrics, 1_000, 10).next, { run: 1_010, held: 1_010 });
  // Only running projects: nothing to expire.
  assert.equal(updateActiveHoldMap({}, metrics, 1_000, 90).nextExpiryAt, null);
  // Cooldown 0 disables holds entirely.
  assert.deepEqual(updateActiveHoldMap(prev, metrics, 1_000, 0), { next: {}, nextExpiryAt: null });
});

test("promote fast, demote slow: a finished project keeps its running-tier slot until its hold expires", () => {
  const projects = [P("busy"), P("done"), P("fresh")];
  const t0 = 10_000;
  const running = [T("busy", { status: "active", lastActivityAt: 10 }), T("done", { status: "active", lastActivityAt: 5 }), T("fresh", { lastActivityAt: 900 })];
  const opts = { mode: "running-first" as const, lockedTop: [], demoteCooldownMs: 90_000 };
  const first = computeProjectOrder(projects, running, { ...opts, now: t0 });
  assert.deepEqual(first.orderedProjectIds, ["busy", "done", "fresh"], "promoted immediately while running");
  const hold = updateActiveHoldMap({}, first.metrics, t0, 90_000).next;

  // "done" finishes; "fresh" has newer activity but is idle.
  const finished = [T("busy", { status: "active", lastActivityAt: 10 }), T("done", { lastActivityAt: 5 }), T("fresh", { lastActivityAt: 900 })];
  const during = computeProjectOrder(projects, finished, { ...opts, now: t0 + 89_999, recentActiveUntil: hold });
  assert.deepEqual(during.orderedProjectIds, ["busy", "done", "fresh"], "held during cooldown");
  const after = computeProjectOrder(projects, finished, { ...opts, now: t0 + 90_000, recentActiveUntil: hold });
  assert.deepEqual(after.orderedProjectIds, ["busy", "fresh", "done"], "demoted once the hold expires");
  // Without demoteCooldownMs (v0.1 callers) holds are ignored.
  const legacy = computeProjectOrder(projects, finished, { mode: "running-first", lockedTop: [], now: t0, recentActiveUntil: hold });
  assert.deepEqual(legacy.orderedProjectIds, ["busy", "fresh", "done"]);
});

test("detectManualReorder: true only when surviving projects change relative order", () => {
  const written = ["a", "b", "c"];
  assert.equal(detectManualReorder(written, ["pinned", ...order(["a", "b", "c"]), "threads"]), false, "unchanged");
  assert.equal(detectManualReorder(written, ["pinned", ...order(["b", "a", "c"])]), true, "two projects swapped");
  assert.equal(detectManualReorder(written, order(["a", "c", "b"])), true, "drag to the bottom");
  assert.equal(detectManualReorder(written, order(["new", "a", "b", "c"])), false, "project added");
  assert.equal(detectManualReorder(written, order(["a", "new", "c"])), false, "project hidden and another added");
  assert.equal(detectManualReorder(written, order(["a", "c"])), false, "project hidden");
  assert.equal(detectManualReorder(written, ["threads", ...order(["a", "b"]), "pinned", "project:c"]), false, "only non-project sections moved");
  assert.equal(detectManualReorder(written, order(["c"])), false, "fewer than two survivors");
  assert.equal(detectManualReorder([], order(["b", "a"])), false, "no baseline");
  assert.equal(detectManualReorder(written, order(["a", "b", "a", "c"])), false, "duplicate slot: first occurrence counts");
});

test("singleLiftToTopId: returns lifted id only when one project moved to index 0 while others kept order", () => {
  const written = ["a", "b", "c", "d"];
  assert.equal(singleLiftToTopId(written, ["pinned", ...order(["c", "a", "b", "d"])]), "c", "single project lifted to top");
  assert.equal(singleLiftToTopId(written, ["pinned", ...order(["d", "a", "b", "c"])]), "d", "last project lifted to top");
  assert.equal(singleLiftToTopId(written, ["pinned", ...order(["a", "b", "c", "d"])]), null, "unchanged");
  assert.equal(singleLiftToTopId(written, ["pinned", ...order(["a", "c", "b", "d"])]), null, "middle swap is not a lift to top");
  assert.equal(singleLiftToTopId(written, ["pinned", ...order(["c", "b", "a", "d"])]), null, "two changes is not a single lift");
  assert.equal(singleLiftToTopId(written, order(["new", "c", "a", "b", "d"])), "c", "ignores newly added project");
  assert.equal(singleLiftToTopId(["a"], order(["a"])), null, "fewer than two survivors");
});

test("isAutoLiftCandidate: true only for active or newly updated/created visible threads", () => {
  const threads = [
    T("running", { status: "active", lastActivityAt: 100 }),
    T("fresh", { status: "idle", lastActivityAt: 1_500 }),
    T("updated_only", { status: "idle", lastActivityAt: 800, updatedAt: 1_400 }),
    T("stale", { status: "idle", lastActivityAt: 900 }),
    T("archived", { status: "active", archivedAt: 1_600, lastActivityAt: 2_000 }),
    T("hidden", { status: "active", visibility: "hidden", lastActivityAt: 2_000 }),
  ];
  assert.equal(isAutoLiftCandidate("running", threads, 1_000), true, "active thread");
  assert.equal(isAutoLiftCandidate("fresh", threads, 1_000), true, "idle thread updated after last sort");
  assert.equal(isAutoLiftCandidate("updated_only", threads, 1_000), true, "idle thread with newer updatedAt than older lastActivityAt");
  assert.equal(isAutoLiftCandidate("stale", threads, 1_000), false, "idle thread with no new activity");
  assert.equal(isAutoLiftCandidate("empty", threads, 1_000), false, "project with no threads");
  assert.equal(isAutoLiftCandidate("archived", threads, 1_000), false, "archived thread ignored");
  assert.equal(isAutoLiftCandidate("hidden", threads, 1_000), false, "hidden thread ignored");
});

test("mergePinnedList puts KV pins first, then the setting, lowercased and de-duplicated", () => {
  assert.deepEqual(mergePinnedList(["P_Room", "p_evo"], ["p_room", "idle", " "]), ["p_room", "p_evo", "idle"]);
  assert.deepEqual(mergePinnedList([], []), []);
  const r = computeProjectOrder([P("p_evo", "EvoTray"), P("P_Room", "Room"), P("x")], [T("x", { status: "active" })], {
    mode: "running-first",
    lockedTop: mergePinnedList(["P_Room"], ["evotray"]),
  });
  assert.deepEqual(r.orderedProjectIds, ["P_Room", "p_evo", "x"]);
});

test("an already-sorted order is reproduced exactly so the caller can skip the write", () => {
  const projects = [P("a"), P("b")];
  const threads = [T("a", { status: "active", lastActivityAt: 5 })];
  const current = ["pinned", "project:a", "project:b"];
  const r = computeProjectOrder(projects, threads, { mode: "running-first", lockedTop: [], currentSectionOrder: current });
  assert.equal(ordersEqual(r.nextSectionOrder, current), true);
});
