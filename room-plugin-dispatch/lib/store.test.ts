import assert from "node:assert/strict";
import { test } from "node:test";
import { createDispatchStore, stateKey } from "./store.ts";
import type { DispatchSlip, SlipKind } from "./schemas.ts";

function fixture() {
  const values = new Map<string, unknown>();
  let now = 42_000;
  const kv = {
    async get(key: string) { return structuredClone(values.get(key)); },
    async set(key: string, value: unknown) { values.set(key, structuredClone(value)); },
  };
  const sendInput = { title: "Ready", kind: "info", source: "Tests" } as const;
  const make = () => createDispatchStore(kv, () => now);
  return { make, store: make(), values, kv, sendInput, advance(ms: number) { now += ms; return now; } };
}

test("persists serials, defaults and safe display text across store instances", async () => {
  const f = fixture();
  const first = await f.store.send({ ...f.sendInput, title: "Ready thr_ref", body: "See auto_p_0cldienow",
    source: "env_mh36gwqvnh", projectName: "proj_xrqgijwi5d", threadTitle: "Ready thr_ref" });
  assert.ok(first);
  assert.equal(first.title, "Ready");
  assert.equal(first.body, "See");
  assert.equal(first.source, "Dispatch");
  assert.equal(first.projectName, null);
  assert.equal(first.threadTitle, "Ready");
  assert.equal(first.sticky, true);
  const another = f.make();
  assert.deepEqual((await another.state()).active, [first]);
  const second = await another.send({ ...f.sendInput, sticky: false });
  assert.ok(second);
  assert.equal(second.serial, "D-002");
  assert.notEqual(second.id, first.id);
  assert.equal(second.sticky, false);
  assert.deepEqual([...f.values.keys()], [stateKey]);
});

test("serializes concurrent writes and recovers the queue after a failed write", async () => {
  const f = fixture();
  let fail = true;
  const store = createDispatchStore({
    get: f.kv.get,
    async set(key, value) {
      await new Promise<void>((resolve) => setImmediate(resolve));
      if (fail) { fail = false; throw new Error("Storage unavailable"); }
      await f.kv.set(key, value);
    },
  });
  const [first, ...rest] = await Promise.allSettled(Array.from({ length: 12 }, () => store.send(f.sendInput)));
  assert.equal(first.status, "rejected");
  assert.ok(rest.every((result) => result.status === "fulfilled"));
  const { active } = await store.state();
  assert.equal(active.length, rest.length);
  assert.deepEqual(active.map(({ serial }) => serial).reverse(),
    rest.map((_, index) => "D-" + String(index + 1).padStart(3, "0")));
  assert.equal(new Set(active.map(({ id }) => id)).size, rest.length);
});

test("dedupe refreshes and unsnoozes a pending slip, but creates a new serial after acknowledgment", async () => {
  const f = fixture();
  const input = { ...f.sendInput, dedupeKey: "same", body: "Before" };
  const original = await f.store.send(input);
  assert.ok(original);
  await f.store.snooze(original.id, 10);
  const now = f.advance(10);
  const updated = await f.store.send({ ...input, title: "Updated", body: "After" });
  assert.deepEqual(updated, { ...original, title: "Updated", body: "After", createdAt: now });
  assert.deepEqual((await f.store.state()).active, [updated]);
  assert.equal(await f.store.acknowledge({ id: original.serial }), 1);
  assert.equal((await f.store.send(input))?.serial, "D-002");
});

test("queries snoozes and expires at the exact deadline, with urgency and recency ordering", async () => {
  const f = fixture();
  for (const kind of ["info", "input", "done", "error"] as SlipKind[]) {
    await f.store.send({ ...f.sendInput, kind });
    f.advance(1);
  }
  const ordered = (await f.store.state()).active;
  assert.deepEqual(ordered.map(({ kind }) => kind), ["error", "input", "done", "info"]);
  const until = await f.store.snooze(ordered[0].id, 1);
  assert.equal((await f.store.state()).snoozedCount, 1);
  const before = f.advance(59_999);
  assert.equal((await f.store.expiredSince(before - 1)).changed, false);
  assert.equal(f.advance(1), until);
  assert.deepEqual(await f.store.expiredSince(before), { changed: true, now: until });
  assert.equal((await f.store.state()).active[0].id, ordered[0].id);
  assert.equal((await f.store.state()).snoozedCount, 0);
});

test("mute gates automatic sends and preserves the one-shot watch until an eligible completion", async () => {
  const f = fixture();
  await f.store.watch("thr_ready", true);
  const deadline = await f.store.mute(1);
  assert.equal((await f.make().state()).mutedUntil, deadline);
  assert.equal(await f.store.send(f.sendInput, true), null);
  assert.ok(await f.store.send(f.sendInput));
  assert.equal(await f.store.finishThread("thr_ready", f.sendInput, true, false), null);
  assert.deepEqual((await f.store.state()).watchedThreads, ["thr_ready"]);
  f.advance(60_000);
  const results = await Promise.all(Array.from({ length: 2 }, () =>
    f.store.finishThread("thr_ready", { ...f.sendInput, kind: "done" }, true, false)));
  assert.equal(results.filter(Boolean).length, 1);
  assert.equal(results[0]?.source, "Watched thread");
  assert.deepEqual((await f.store.state()).watchedThreads, []);
  assert.equal((await f.store.state()).mutedUntil, null);
});

test("evicts the oldest acknowledgment first at 100 slips and retains the 20 latest in history", async () => {
  const f = fixture();
  const pending = await f.store.send(f.sendInput);
  assert.ok(pending);
  const acknowledged: DispatchSlip[] = [];
  for (let index = 0; index < 25; index++) {
    const slip = await f.store.send(f.sendInput);
    assert.ok(slip);
    f.advance(1);
    await f.store.acknowledge({ id: slip.id });
    acknowledged.push(slip);
  }
  for (let index = 0; index < 75; index++) await f.store.send(f.sendInput);
  const { active, history } = await f.store.state();
  assert.equal(active.length, 76);
  assert.ok(active.some(({ id }) => id === pending.id));
  assert.deepEqual(history.map(({ id }) => id), acknowledged.slice(-20).reverse().map(({ id }) => id));
  const persisted = f.values.get(stateKey) as { slips: typeof active };
  assert.equal(persisted.slips.length, 100);
  assert.ok(!persisted.slips.some(({ id }) => id === acknowledged[0].id));
});

test("bounds watches and treats duplicate subscriptions as one entry", async () => {
  const f = fixture();
  const ids = Array.from({ length: 101 }, (_, index) => "thr_" + index);
  for (const id of ids) await f.store.watch(id, true);
  assert.equal((await f.store.watch(ids.at(-1)!, true)).changed, false);
  assert.deepEqual((await f.store.state()).watchedThreads, ids.slice(1));
});

test("keeps maximum-width Unicode slips within the host KV byte limit", async () => {
  const f = fixture();
  const large = "漢";
  const slips = await Promise.all(Array.from({ length: 100 }, (_, i) => f.store.send({
    ...f.sendInput, title: large.repeat(120), body: large.repeat(400), source: large.repeat(48),
    projectName: large.repeat(120), threadTitle: large.repeat(120), threadId: "t".repeat(128),
    projectId: "p".repeat(128), dedupeKey: "k".repeat(190) + i,
  })));
  assert.ok(slips.at(-1));
  assert.ok(Buffer.byteLength(JSON.stringify(f.values.get(stateKey))) <= 256_000);
  const active = (await f.store.state()).active;
  assert.ok(active.length > 0 && active.length < slips.length);
  assert.equal(active[0].id, slips.at(-1)?.id);
});
