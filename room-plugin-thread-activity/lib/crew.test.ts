import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { mkdir, mkdtemp, rm, symlink, utimes, writeFile } from "node:fs/promises";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { createCrewScopeClassifier, externalFeedSettings, readCrewRuns } from "./crew.ts";

const threadId = "thr_current";
const projectRoots = ["C:/Proj/", "/home/me/App"];
const startedAt = "2026-12-07T17:55:00.000Z";

async function fixture(t: TestContext) {
  const dir = await mkdtemp(join(tmpdir(), "thread-activity-crew-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

function status(dir: string, id: string, overrides: Record<string, unknown> = {}) {
  const path = join(dir, id + ".status.json");
  const row = {
    id, state: "done", outcome: "done", role: "builder", name: "Mason",
    provider: "openai", model: "gpt-6.2-sol", effort: "medium",
    launchSession: threadId, cwd: null, pid: null, at: startedAt, task: null,
    ...overrides,
  };
  const updated = new Date(typeof row.at === "string" && Number.isFinite(Date.parse(row.at)) ? row.at : startedAt);
  return writeFile(path, JSON.stringify(row)).then(() => utimes(path, updated, updated));
}

test("classifies thread first and matches whole absolute project paths", () => {
  const classifyScope = createCrewScopeClassifier(threadId, projectRoots);
  assert.equal(classifyScope({ launchSession: threadId, cwd: null }), "thread");
  for (const cwd of ["c:\\PROJ\\lib", "C:/proj", "C:/Proj/./nested", "/home/me/App/src"]) {
    assert.equal(classifyScope({ launchSession: "thr_other", cwd }), "project", cwd);
  }
  for (const cwd of ["C:/Proj2", "C:/Proj/../Proj2", "C:Proj", "Proj/lib", "/home/me/app", null]) {
    assert.equal(classifyScope({ launchSession: null, cwd }), null, String(cwd));
  }
});

test("reads real-shape statuses, aggregates attempt data and checks sibling artifacts", async (t) => {
  const dir = await fixture(t);
  const finished = "20261207-175500-builder";
  const project = "20261207-174500-reviewer";
  const queued = "20261207-174000-builder";
  const running = "20261207-173000-builder";
  const attempts = [
    { n: 1, ms: 42_000, usage: { input: 25, output: 3, cacheRead: 50 }, provider: "openai" },
    { n: 2, ms: 1_500, usage: { input: 5, output: 0 }, provider: "openai" },
    { n: 3, ms: 500, usage: null },
  ];
  await Promise.all([
    status(dir, finished, { outcome: "partial", attempts, task: "  ## Update thr_child " + "x".repeat(200) }),
    status(dir, project, { launchSession: null, cwd: "c:\\PROJ\\src", at: "2026-12-07T17:45:00Z", state: "lost" }),
    status(dir, queued, { state: "queued", at: "2026-12-07T17:40:00Z" }),
    status(dir, running, { state: "running", pid: 341, at: "2026-12-07T17:30:00Z" }),
    status(dir, "20261207-180000-builder", { launchSession: "thr_other", cwd: "C:/Proj2" }),
    status(dir, "20261207-180100-builder", { at: "invalid timestamp" }),
    status(dir, "20261207-180200-builder", { id: "mismatched" }),
    writeFile(join(dir, "20261207-180300-builder.status.json"), "{incomplete"),
    writeFile(join(dir, `${finished}.md`), "Report"),
    writeFile(join(dir, `${finished}.diff`), "Diff"),
    mkdir(join(dir, `${project}.diff`)),
  ]);

  const { runs, warning, coverage } = await readCrewRuns("evo-crew", dir, threadId, projectRoots);
  assert.equal(warning, null);
  assert.equal(coverage, "complete");
  assert.deepEqual(runs.map(({ id, scope }) => [id, scope]), [
    [queued, "thread"], [running, "thread"], [finished, "thread"], [project, "project"],
  ]);
  const run = runs.find(({ id }) => id === finished);
  assert.ok(run);
  assert.equal(run.startedAt, startedAt);
  assert.equal(run.effort, "medium");
  assert.equal(run.outcome, "partial");
  assert.equal(run.durationMs, attempts.reduce((sum, attempt) => sum + attempt.ms, 0));
  assert.deepEqual(run.usage, {
    input: attempts.reduce((sum, attempt) => sum + (attempt.usage?.input ?? 0), 0),
    output: attempts.reduce((sum, attempt) => sum + (attempt.usage?.output ?? 0), 0),
  });
  assert.equal(run.title.length, 90);
  assert.ok(run.title.startsWith("Update xx"));
  assert.doesNotMatch(run.title, /\[reference\]|thr_/);
  assert.equal(run.summary, null);
  assert.equal(run.updatedAt, startedAt);
  assert.equal("pid" in run, false);
  assert.equal(run.reportPath, join(dir, `${finished}.md`));
  assert.equal(run.diffPath, join(dir, `${finished}.diff`));
  assert.equal(runs[3].diffPath, null);
  assert.equal(runs[3].reportPath, null);
  assert.equal(runs[3].durationMs, null);
  assert.equal(runs[3].usage, null);
});

test("keeps older running thread workers after more than 125 unrelated statuses", async (t) => {
  const dir = await fixture(t);
  const older = "20261207-160000-builder";
  await status(dir, older, { state: "running", at: "2026-12-07T16:00:00Z" });
  for (const index of Array.from({ length: 130 }, (_, index) => index)) {
    await status(dir, "20261207-" + (170000 + index) + "-builder", { launchSession: "thr_other" });
  }
  const { runs, coverage } = await readCrewRuns("evo-crew", dir, threadId, projectRoots);
  assert.deepEqual(runs.map(({ id }) => id), [older]);
  assert.equal(coverage, "complete");
});

test("reads workspace workers once and attributes them by thread or the most specific project path", async (t) => {
  const dir = await fixture(t);
  await Promise.all([
    status(dir, "local", { cwd: "C:/Proj/nested/src" }),
    status(dir, "by-path", { launchSession: null, cwd: "C:/Proj/nested/src" }),
    status(dir, "by-thread", { launchSession: "thr_remote", cwd: "C:/Proj/src", state: "running" }),
    status(dir, "unknown", { launchSession: null, cwd: "C:/Proj/nested2/../../Other", state: "running" }),
  ]);
  const { runs, coverage } = await readCrewRuns("evo-crew", dir, threadId, projectRoots, "A", {
    projects: [
      { id: "A", name: "Parent", sources: [{ type: "local_path", path: "C:/Proj" }] },
      { id: "B", name: "Nested", sources: [{ type: "local_path", path: "C:/Proj/nested" }] },
    ],
    threadProjects: new Map([["thr_remote", "B"]]),
  });
  assert.equal(coverage, "complete");
  assert.deepEqual(Object.fromEntries(runs.map(({ id, scope, projectId, projectName }) => [id, [scope, projectId, projectName]])), {
    local: ["thread", "A", "Parent"], "by-path": ["workspace", "B", "Nested"],
    "by-thread": ["workspace", "B", "Nested"], unknown: ["workspace", null, null],
  });
});

test("caps the 400 newest status reads and flags scan and output truncation independently", async (t) => {
  const dir = await fixture(t);
  const ids = Array.from({ length: 401 }, (_, index) => "job-" + String(index).padStart(3, "0"));
  await Promise.all(ids.slice(340).map((id, index) => status(dir, id, {
    at: new Date(Date.parse(startedAt) + (index + 340) * 1_000).toISOString(),
  })));
  const capped = await readCrewRuns("evo-crew", dir, threadId, projectRoots);
  assert.deepEqual(capped.runs.map(({ id }) => id), ids.slice(-60).reverse());
  assert.equal(capped.coverage, "partial");
  for (let index = 0; index < 340; index++) {
    await status(dir, ids[index], {
      launchSession: index < 2 ? threadId : "thr_other",
      state: "running",
      at: new Date(Date.parse(startedAt) + index * 1_000).toISOString(),
    });
  }
  // The thread's oldest run is outside the scan, the next oldest is inside.
  const scanned = await readCrewRuns("evo-crew", dir, threadId, projectRoots);
  assert.equal(scanned.runs[0]?.id, ids[1]);
  assert.ok(!scanned.runs.some(({ id }) => id === ids[0]));
  await Promise.all(ids.slice(340, 343).map((id) => rm(join(dir, id + ".status.json"))));
  assert.equal((await readCrewRuns("evo-crew", dir, threadId, projectRoots)).coverage, "complete");
  for (const id of ids.slice(340, 343)) await status(dir, id, { launchSession: "thr_other" });
  const scanOnly = await readCrewRuns("evo-crew", dir, threadId, projectRoots);
  assert.equal(scanOnly.runs.length, 59);
  assert.equal(scanOnly.coverage, "partial");
});

test("maps versioned generic statuses by thread, project ID, or working directory", async (t) => {
  const dir = await fixture(t);
  const projectId = "proj_current";
  const row = {
    schemaVersion: 1, title: "## Task: **Reindex notes**", state: "succeeded",
    updatedAt: startedAt, summary: "Compare with thr_child.", durationMs: 8_500,
  };
  const write = (id: string, override: Record<string, unknown>) =>
    writeFile(join(dir, id + ".status.json"), JSON.stringify({ ...row, id, ...override }));
  await Promise.all([
    write("thread-run", { threadId, projectId: "proj_other", name: "Avery" }),
    write("project-run", { projectId, state: "queued", updatedAt: Date.parse(startedAt) }),
    write("cwd-run", { cwd: "C:/Proj/worker", state: "running" }),
    write("other-project", { projectId: "proj_other", cwd: "C:/Proj/worker" }),
    write("wrong-version", { threadId, schemaVersion: 2 }),
    write("wrong-id", { threadId, id: "../other" }),
    write("wrong-state", { threadId, state: "done" }),
    write("wrong-time", { threadId, updatedAt: 1e20 }),
    status(dir, "evo-only"),
  ]);
  const { runs, coverage } = await readCrewRuns("json-folder", dir, threadId, projectRoots, projectId);
  assert.equal(coverage, "complete");
  assert.deepEqual(Object.fromEntries(runs.map(({ id, scope }) => [id, scope])),
    { "thread-run": "thread", "project-run": "project", "cwd-run": "project" });
  const run = runs.find(({ id }) => id === "thread-run");
  assert.ok(run);
  assert.equal(run.title, "Reindex notes");
  assert.equal(run.summary, "Compare with.");
  assert.equal(run.state, row.state);
  assert.equal(run.name, "Avery");
  assert.equal(run.durationMs, row.durationMs);
  assert.equal(run.startedAt, null);
  assert.equal(run.updatedAt, startedAt);
  assert.equal(runs.find(({ id }) => id === "project-run")?.name, null);
});

test("skips symlinked statuses and artifacts and rejects oversized status reads", async (t) => {
  const dir = await fixture(t);
  const outside = await fixture(t);
  await status(dir, "valid");
  await status(dir, "too-big", { task: "x".repeat(256 * 1024) });
  await status(outside, "link");
  await writeFile(join(outside, "outside-report"), "External file");
  await symlink(join(outside, "link.status.json"), join(dir, "link.status.json"), "file");
  await symlink(join(outside, "outside-report"), join(dir, "valid.md"), "file");
  await writeFile(join(dir, "valid.diff"), "Regular diff");

  const { runs, coverage } = await readCrewRuns("evo-crew", dir, threadId, projectRoots);
  assert.deepEqual(runs.map(({ id }) => id), ["valid"]);
  assert.equal(runs[0].reportPath, null);
  assert.equal(runs[0].diffPath, join(dir, "valid.diff"));
  assert.equal(coverage, "complete");
});

test("off mode ignores the configured directory and performs no filesystem calls", async (t) => {
  const spies = (["readdir", "lstat", "open", "realpath"] as const).map((method) =>
    t.mock.method(fs, method, () => { throw new Error("Unexpected filesystem call"); }));
  syncBuiltinESMExports();
  try {
    const config = externalFeedSettings({
      externalMode: "off", externalRunsDir: "ignored", externalLabel: "Unpublished preset",
    });
    assert.deepEqual(config, { mode: "off", enabled: false, directory: "", label: "External Workers" });
    assert.deepEqual(await readCrewRuns(config.mode, "ignored", threadId, projectRoots),
      { runs: [], warning: null, coverage: "complete" });
    for (const spy of spies) assert.equal(spy.mock.callCount(), 0);
  } finally {
    t.mock.restoreAll();
    syncBuiltinESMExports();
  }
});

test("resolves the Evo preset and flags missing or invalid external folders as unavailable", async (t) => {
  const preset = externalFeedSettings({ externalMode: "evo-crew", externalRunsDir: " ", externalLabel: "" });
  assert.equal(preset.directory, "C:\\Workspace\\01_Evo\\data\\crew\\runs");
  assert.equal(preset.label, "Evo Crew");
  const generic = externalFeedSettings({
    externalMode: "json-folder", externalRunsDir: " C:/example ", externalLabel: " Workers ",
  });
  assert.deepEqual(generic, { mode: "json-folder", enabled: true, directory: "C:/example", label: "Workers" });

  const dir = await fixture(t);
  const file = join(dir, "file");
  await writeFile(file, "");
  for (const path of [" ", join(dir, "missing"), file]) {
    const result = await readCrewRuns("json-folder", path, threadId, projectRoots);
    assert.deepEqual(result.runs, []);
    assert.equal(result.coverage, "unavailable");
    assert.match(result.warning ?? "", /external runs folder|configured runs folder/);
  }
});

function assertStrictJsonValues(value: unknown, path = "$"): void {
  assert.notEqual(value, undefined, `${path} must not be undefined`);
  if (Array.isArray(value)) {
    value.forEach((item, index) => assertStrictJsonValues(item, `${path}[${index}]`));
  } else if (value !== null && typeof value === "object") {
    for (const [key, nested] of Object.entries(value)) {
      assertStrictJsonValues(nested, `${path}.${key}`);
    }
  }
}

test("emits strict JSON values with no undefined fields across local and workspace scopes", async (t) => {
  const dir = await fixture(t);
  await status(dir, "local-run", { launchSession: threadId });
  const localNoProject = await readCrewRuns("evo-crew", dir, threadId, projectRoots);
  assert.equal(localNoProject.runs.length, 1);
  assert.equal(localNoProject.runs[0].projectId, null);
  assert.equal(localNoProject.runs[0].projectName, null);
  assertStrictJsonValues(localNoProject);

  const workspace = await readCrewRuns("evo-crew", dir, threadId, projectRoots, "proj_main", {
    projects: [{ id: "proj_main", name: "Main", sources: [{ type: "local_path", path: "C:/Proj" }] }],
    threadProjects: new Map([[threadId, "proj_main"]]),
  });
  assert.equal(workspace.runs.length, 1);
  assertStrictJsonValues(workspace);
});
