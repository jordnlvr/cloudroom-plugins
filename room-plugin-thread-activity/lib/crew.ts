import { constants } from "node:fs";
import { lstat, open, readdir, realpath } from "node:fs/promises";
import { join, posix, resolve, win32 } from "node:path";
import { z } from "zod";
import { extractCrewHeadline, extractCrewSummary, isActiveCrewRun, timestampMs } from "./format.ts";

const STATUS_SUFFIX = ".status.json";
const MAX_STATUS_BYTES = 256 * 1024;
const MAX_FILES = 400;
const MAX_RUNS = 60;
const BATCH_SIZE = 16;

export const externalModeSchema = z.enum(["off", "json-folder", "evo-crew"]);
export const coverageSchema = z.enum(["complete", "partial", "unavailable"]);
export const externalConfigSchema = z.object({
  mode: externalModeSchema,
  enabled: z.boolean(),
  label: z.string(),
});
type ExternalMode = z.infer<typeof externalModeSchema>;

export function externalFeedSettings(settings: {
  externalMode: string; externalRunsDir: string; externalLabel: string;
}) {
  const mode = externalModeSchema.catch("off").parse(settings.externalMode);
  if (mode === "off") return { mode, enabled: false, label: "External Workers", directory: "" };
  const evo = mode === "evo-crew";
  return {
    mode,
    enabled: true,
    label: settings.externalLabel.trim() || (evo ? "Evo Crew" : "External Workers"),
    directory: settings.externalRunsDir.trim() || (evo ? "C:\\Workspace\\01_Evo\\data\\crew\\runs" : ""),
  };
}

const runId = z.string().regex(/^[a-zA-Z0-9._-]+$/).refine((id) => id !== "." && id !== "..");
const optionalText = z.string().nullish().transform((value) => value?.trim() || null);
const optionalCount = z.number().int().nonnegative().nullish();
const workerIdentity = z.object({
  id: runId,
  role: optionalText,
  name: optionalText,
  provider: optionalText,
  model: optionalText,
  cwd: optionalText,
});
const evoStatus = workerIdentity.extend({
  state: z.string().min(1),
  outcome: optionalText,
  effort: optionalText,
  launchSession: optionalText,
  at: z.iso.datetime({ offset: true }),
  task: optionalText,
  attempts: z.array(z.object({
    ms: z.number().nonnegative().nullish(),
    usage: z.object({ input: optionalCount, output: optionalCount }).nullish(),
  })).nullish(),
});
const genericStatus = workerIdentity.extend({
  schemaVersion: z.literal(1),
  title: z.string().trim().min(1),
  state: z.enum(["queued", "running", "succeeded", "failed", "cancelled"]),
  updatedAt: z.union([z.iso.datetime({ offset: true }), z.number()]).transform((at, ctx) => {
    const ms = timestampMs(at);
    if (ms !== null) return new Date(ms).toISOString();
    ctx.addIssue({ code: "custom", message: "Invalid update timestamp." });
    return z.NEVER;
  }),
  projectId: optionalText,
  threadId: optionalText,
  summary: optionalText,
  durationMs: z.number().nonnegative().nullish(),
});

export const externalWorkerRunSchema = workerIdentity.omit({ cwd: true }).extend({
  state: z.string(),
  outcome: z.string().nullable(),
  effort: z.string().nullable(),
  title: z.string(),
  summary: z.string().nullable(),
  startedAt: z.string().nullable(),
  updatedAt: z.string(),
  scope: z.enum(["thread", "project", "workspace"]),
  projectId: z.string().nullable().optional(),
  projectName: z.string().nullable().optional(),
  durationMs: z.number().nullable(),
  usage: z.object({ input: z.number().nullable(), output: z.number().nullable() }).nullable(),
  reportPath: z.string().nullable(),
  diffPath: z.string().nullable(),
});
export type ExternalWorkerRun = z.infer<typeof externalWorkerRunSchema>;
type RunData = Omit<ExternalWorkerRun, "reportPath" | "diffPath">;
type RunScope = Pick<RunData, "scope" | "projectId" | "projectName">;
type RunLocation = { launchSession?: string | null; threadId?: string | null; projectId?: string | null; cwd?: string | null };
export type CrewWorkspace = {
  projects: readonly { id: string; name: string; sources: readonly { type: string; path: string }[] }[] | null;
  threadProjects: ReadonlyMap<string, string>;
};
type FeedResult = {
  runs: ExternalWorkerRun[];
  warning: string | null;
  coverage: z.infer<typeof coverageSchema>;
};

function normalizedPath(value: string): string | null {
  const path = value.trim().replace(/\\/g, "/").replace(/^\/\/\?\/UNC\//i, "//").replace(/^\/\/\?\//, "");
  if (/^[a-z]:\/|^\/\/[^/]+\/[^/]+/i.test(path)) {
    return win32.normalize(path).replace(/\\/g, "/").replace(/\/$/, "").toLowerCase();
  }
  return path.startsWith("/") ? posix.normalize(path).replace(/\/$/, "") || "/" : null;
}

export function createCrewScopeClassifier(threadId: string, projectRoots: readonly string[], projectId?: string) {
  const roots = projectRoots.map(normalizedPath).filter((root) => root !== null);
  return (run: RunLocation): "thread" | "project" | null => {
    if (run.threadId === threadId || run.launchSession === threadId) return "thread";
    if (run.projectId) return run.projectId === projectId ? "project" : null;
    const cwd = typeof run.cwd === "string" ? normalizedPath(run.cwd) : null;
    return cwd && roots.some((root) => cwd === root || cwd.startsWith(root === "/" ? root : root + "/"))
      ? "project" : null;
  };
}

function createWorkspaceClassifier(threadId: string, projectId: string | undefined, workspace: CrewWorkspace) {
  const projects = workspace.projects ?? [];
  const names = new Map(projects.map((project) => [project.id, project.name]));
  const roots = projects.flatMap((project) => project.sources.flatMap((source) => {
    const path = source.type === "local_path" ? normalizedPath(source.path) : null;
    return path === null ? [] : [{ path, projectId: project.id }];
  })).sort((a, b) => b.path.length - a.path.length);
  return (run: RunLocation): RunScope => {
    const linkedThread = run.threadId ?? run.launchSession;
    const cwd = run.cwd ? normalizedPath(run.cwd) : null;
    const threadMatch = linkedThread === threadId;
    const matchedProject = (threadMatch ? projectId : run.projectId) ??
      (linkedThread ? workspace.threadProjects.get(linkedThread) : undefined) ??
      (cwd ? roots.find(({ path }) => cwd === path || cwd.startsWith(path === "/" ? path : path + "/"))?.projectId : undefined);
    return {
      scope: threadMatch ? "thread" : matchedProject && matchedProject === projectId ? "project" : "workspace",
      projectId: matchedProject ?? null,
      projectName: matchedProject ? names.get(matchedProject) ?? null : null,
    };
  };
}

function sumKnown(values: (number | null | undefined)[]): number | null {
  return values.reduce<number | null>((sum, value) => value == null ? sum : (sum ?? 0) + value, null);
}

function parseRun(
  raw: unknown, expectedId: string, mode: Exclude<ExternalMode, "off">, modifiedAt: number,
  classifyScope: (run: RunLocation) => RunScope | null,
): RunData | null {
  if (mode === "json-folder") {
    const parsed = genericStatus.safeParse(raw);
    if (!parsed.success || parsed.data.id !== expectedId) return null;
    const { id, name, role, provider, model, title: rawTitle, state, updatedAt, summary, durationMs } = parsed.data;
    const scope = classifyScope(parsed.data);
    if (!scope) return null;
    const title = extractCrewHeadline(rawTitle, name ?? "External worker");
    return {
      id, name, role, provider, model, title, state, ...scope, outcome: null, effort: null, startedAt: null,
      updatedAt, durationMs: durationMs ?? null, usage: null,
      summary: extractCrewSummary(summary, title) ?? extractCrewSummary(rawTitle, title),
    };
  }

  const parsed = evoStatus.safeParse(raw);
  if (!parsed.success || parsed.data.id !== expectedId) return null;
  const scope = classifyScope(parsed.data);
  if (!scope) return null;
  const { id, name, role, provider, model, state, outcome, effort, at, task } = parsed.data;
  const attempts = parsed.data.attempts ?? [];
  const title = extractCrewHeadline(task, name ?? "External worker");
  const input = sumKnown(attempts.map((attempt) => attempt.usage?.input));
  const output = sumKnown(attempts.map((attempt) => attempt.usage?.output));
  return {
    id, name, role, provider, model, state, outcome, effort, title, ...scope,
    summary: extractCrewSummary(task, title), startedAt: at, updatedAt: new Date(modifiedAt).toISOString(),
    durationMs: sumKnown(attempts.map((attempt) => attempt.ms)),
    usage: input === null && output === null ? null : { input, output },
  };
}

async function inBatches<T, U>(items: readonly T[], worker: (item: T) => Promise<U>): Promise<U[]> {
  const result: U[] = [];
  for (let offset = 0; offset < items.length; offset += BATCH_SIZE) {
    result.push(...await Promise.all(items.slice(offset, offset + BATCH_SIZE).map(worker)));
  }
  return result;
}

async function regularFile(path: string) {
  const stats = await lstat(path, { bigint: true }).catch(() => null);
  return stats?.isFile() ? stats : null;
}

async function artifactPath(path: string): Promise<string | null> {
  if (!await regularFile(path)) return null;
  const canonicalPath = await realpath(path).catch(() => null);
  return canonicalPath === path ? path : null;
}

export async function readCrewRuns(
  mode: ExternalMode, directory: string, threadId: string, projectRoots: readonly string[], projectId?: string,
  workspace?: CrewWorkspace,
): Promise<FeedResult> {
  if (mode === "off") return { runs: [], warning: null, coverage: "complete" };
  if (!directory.trim()) {
    return { runs: [], warning: "Set an external runs folder to show workers.", coverage: "unavailable" };
  }
  const localScope = createCrewScopeClassifier(threadId, projectRoots, projectId);
  const classifyScope = workspace ? createWorkspaceClassifier(threadId, projectId, workspace) : (run: RunLocation) => {
    const scope = localScope(run);
    return scope ? { scope, projectId: projectId ?? null, projectName: null } : null;
  };
  try {
    const configured = resolve(directory.trim());
    if (!(await lstat(configured)).isDirectory()) throw new Error("Expected a regular directory.");
    const dir = await realpath(configured);
    const filenames = (await readdir(dir)).filter((name) => name.endsWith(STATUS_SUFFIX));
    const entries = await inBatches(filenames, async (name) => {
      const path = join(dir, name);
      const stats = await regularFile(path);
      return stats ? { name, path, stats } : null;
    });
    const newest = entries.filter((entry) => entry !== null).sort((a, b) =>
      Number(b.stats.mtimeNs - a.stats.mtimeNs) || b.name.localeCompare(a.name));
    const parsed = await inBatches(newest.slice(0, MAX_FILES), async ({ name, path, stats }) => {
      if (stats.size > MAX_STATUS_BYTES) return null;
      try {
        const handle = await open(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
        try {
          const current = await handle.stat({ bigint: true });
          if (!current.isFile() || current.dev !== stats.dev || current.ino !== stats.ino ||
            current.size !== stats.size || current.mtimeNs !== stats.mtimeNs) return null;
          // Bound the read even if a producer grows the file after stat.
          const buffer = Buffer.alloc(Number(current.size) + 1);
          const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
          if (bytesRead !== Number(current.size)) return null;
          return parseRun(JSON.parse(buffer.toString("utf8", 0, bytesRead)),
            name.slice(0, -STATUS_SUFFIX.length), mode, Number(current.mtimeMs), classifyScope);
        } finally {
          await handle.close();
        }
      } catch {
        return null;
      }
    });
    const matched = parsed.filter((run) => run !== null).sort((a, b) =>
      Number(isActiveCrewRun(b)) - Number(isActiveCrewRun(a)) ||
      (isActiveCrewRun(a) && isActiveCrewRun(b) ? Number(b.scope === "thread") - Number(a.scope === "thread") : 0) ||
      Date.parse(b.updatedAt) - Date.parse(a.updatedAt) || b.id.localeCompare(a.id));
    const runs = await inBatches(matched.slice(0, MAX_RUNS), async (run) => ({
      ...run,
      reportPath: await artifactPath(join(dir, run.id + ".md")),
      diffPath: await artifactPath(join(dir, run.id + ".diff")),
    }));
    return { runs, warning: null, coverage: filenames.length > MAX_FILES || matched.length > MAX_RUNS ? "partial" : "complete" };
  } catch {
    return { runs: [], warning: "External workers are unavailable. Check the configured runs folder.", coverage: "unavailable" };
  }
}
