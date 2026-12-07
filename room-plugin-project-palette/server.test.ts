// Run: node --experimental-strip-types --test lib/palette.test.ts server.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import { createFakePluginHost } from "@cloudroom-dev/plugin-sdk/testing";
import plugin from "./server.ts";

async function load() {
  const { bb, harness } = createFakePluginHost({ pluginId: "project-palette" });
  await plugin(bb);
  return harness;
}

type Colors = { colors: Record<string, string>; assigned?: string };

test("set, assign unused, clear and clear_all round-trip through RPC and publish changes", async () => {
  const h = await load();
  assert.deepEqual(await h.callRpc("colors_list", null), { colors: {} });

  const set = (await h.callRpc("colors_set", { projectId: "proj_a", colorId: "sky" })) as Colors;
  assert.deepEqual(set, { colors: { proj_a: "sky" }, assigned: "sky" });

  const auto = (await h.callRpc("colors_assign_unused", { projectId: "proj-b" })) as Colors;
  assert.equal(auto.assigned, "crimson");
  assert.deepEqual(auto.colors, { proj_a: "sky", "proj-b": "crimson" });

  const cleared = (await h.callRpc("colors_clear", { projectId: "proj_a" })) as Colors;
  assert.deepEqual(cleared, { colors: { "proj-b": "crimson" } });

  assert.deepEqual(await h.callRpc("colors_clear_all", null), { colors: {} });
  const published = h.realtimeSignals.filter((s) => JSON.stringify(s).includes("colors-changed"));
  assert.equal(published.length, 4, "one colors-changed publish per mutation");
});

test("registers the project-palette CLI and stores colors under the project-palette key", async () => {
  const { bb, harness } = createFakePluginHost({ pluginId: "project-palette" });
  await plugin(bb);
  const cli = harness.registrations.cli;
  assert.equal(cli?.name, "project-palette");
  assert.deepEqual(cli?.commands.map((c) => c.name), ["list", "set", "auto", "clear", "palette"]);
  for (const c of cli?.commands ?? []) assert.ok(c.usage?.startsWith(`room-cli project-palette ${c.name}`), String(c.usage));
  const help = await harness.runCli(["help"]);
  assert.equal(help.exitCode, 0);
  assert.ok(String(help.stdout).includes("room-cli project-palette set <projectId>"));
  assert.ok(!String(help.stdout).includes("project-colors"), "no old CLI name in help");
  assert.deepEqual([...harness.registrations.rpcMethods].sort(), ["colors_assign_unused", "colors_clear", "colors_clear_all", "colors_list", "colors_set"]);
  await harness.callRpc("colors_set", { projectId: "proj_a", colorId: "teal" });
  assert.deepEqual(await bb.storage.kv.get("project-palette"), { proj_a: "teal" });
  assert.equal(await bb.storage.kv.get("project-colors"), undefined, "old key is never written");
});

test("RPC rejects malformed project ids, unknown colors and extra keys", async () => {
  const h = await load();
  await assert.rejects(h.callRpc("colors_set", { projectId: 'x"]{}', colorId: "sky" }));
  await assert.rejects(h.callRpc("colors_set", { projectId: "a".repeat(129), colorId: "sky" }));
  await assert.rejects(h.callRpc("colors_set", { projectId: "ok", colorId: "chartreuse" }));
  await assert.rejects(h.callRpc("colors_clear", { projectId: "ok", extra: 1 }));
  assert.deepEqual(await h.callRpc("colors_list", null), { colors: {} });
});

test("RPC stores custom hex lowercase and round-trips it; invalid hex is rejected", async () => {
  const h = await load();
  const set = (await h.callRpc("colors_set", { projectId: "proj_hex", colorId: "#3B82F6" })) as Colors;
  assert.deepEqual(set, { colors: { proj_hex: "#3b82f6" }, assigned: "#3b82f6" });
  assert.deepEqual(await h.callRpc("colors_list", null), { colors: { proj_hex: "#3b82f6" } });
  const named = (await h.callRpc("colors_set", { projectId: "proj_named", colorId: "cerulean" })) as Colors;
  assert.equal(named.assigned, "cerulean");
  for (const bad of ["#fff", "#gggggg", "javascript:", "3b82f6", "#3b82f6ff", " #3b82f6", "#" + "a".repeat(5000)]) {
    await assert.rejects(h.callRpc("colors_set", { projectId: "proj_hex", colorId: bad }), bad.slice(0, 20));
  }
  assert.deepEqual(await h.callRpc("colors_list", null), { colors: { proj_hex: "#3b82f6", proj_named: "cerulean" } });
  const auto = (await h.callRpc("colors_assign_unused", { projectId: "proj_auto" })) as Colors;
  assert.equal(auto.assigned, "crimson", "custom hex never consumes a palette slot");
});

test("concurrent assign_unused calls never hand out the same color", async () => {
  const h = await load();
  const ids = Array.from({ length: 6 }, (_, i) => `p${i}`);
  const results = (await Promise.all(ids.map((projectId) => h.callRpc("colors_assign_unused", { projectId })))) as Colors[];
  const assigned = results.map((r) => r.assigned);
  assert.equal(new Set(assigned).size, 6, `duplicates: ${assigned.join(",")}`);
  const final = (await h.callRpc("colors_list", null)) as Colors;
  assert.equal(Object.keys(final.colors).length, 6, "no write was lost");
});

test("CLI set/auto/clear/list/palette with --json and bounded errors", async () => {
  const h = await load();
  const set = await h.runCli(["set", "proj_a", "rose", "--json"]);
  assert.equal(set.exitCode, 0);
  assert.deepEqual(JSON.parse(String(set.stdout)), { colors: { proj_a: "rose" }, assigned: "rose" });

  const auto = await h.runCli(["auto", "proj_b", "--json"]);
  assert.equal(JSON.parse(String(auto.stdout)).assigned, "crimson");

  const list = await h.runCli(["list"]);
  assert.match(String(list.stdout), /proj_a {2}rose \(Rose\)/);

  const palette = await h.runCli(["palette", "--json"]);
  assert.equal(JSON.parse(String(palette.stdout)).palette.length, 24);

  const clear = await h.runCli(["clear", "proj_a", "--json"]);
  assert.deepEqual(JSON.parse(String(clear.stdout)), { colors: { proj_b: "crimson" } });

  const huge = "z".repeat(5000) + "!";
  const bad = await h.runCli(["set", huge, "sky"]);
  assert.equal(bad.exitCode, 1);
  assert.ok(!String(bad.stderr).includes("zzzz"), "never echoes the bad input");
  const badColor = await h.runCli(["set", "proj_a", huge]);
  assert.equal(badColor.exitCode, 1);
  assert.ok(String(badColor.stderr).length < 200);
  assert.equal((await h.runCli(["bogus"])).exitCode, 1);
});

test("CLI set accepts #rrggbb (normalized) and rejects invalid hex without echoing it", async () => {
  const h = await load();
  const set = await h.runCli(["set", "proj_a", "#A1B2C3", "--json"]);
  assert.equal(set.exitCode, 0);
  assert.deepEqual(JSON.parse(String(set.stdout)), { colors: { proj_a: "#a1b2c3" }, assigned: "#a1b2c3" });
  const text = await h.runCli(["set", "proj_b", "#00ff00"]);
  assert.match(String(text.stdout), /proj_b → #00ff00 \(custom\)/);
  const list = await h.runCli(["list"]);
  assert.match(String(list.stdout), /proj_a {2}#a1b2c3 \(custom\)/);
  for (const bad of ["#fff", "#gggggg", "javascript:", "#zzzzzzzzzzzz"]) {
    const res = await h.runCli(["set", "proj_a", bad]);
    assert.equal(res.exitCode, 1, bad);
    assert.ok(!String(res.stderr).includes(bad), `never echoes ${bad}`);
    assert.ok(String(res.stderr).length < 200);
  }
  const final = await h.runCli(["list", "--json"]);
  assert.deepEqual(JSON.parse(String(final.stdout)), { colors: { proj_a: "#a1b2c3", proj_b: "#00ff00" } });
});
