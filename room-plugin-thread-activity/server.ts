import { defineRpcContract, type RoomPluginApi } from "@cloudroom-dev/plugin-sdk";
import { lstatSync, watch, type FSWatcher } from "node:fs";
import { z } from "zod";
import {
  coverageSchema, externalConfigSchema, externalFeedSettings, externalWorkerRunSchema, readCrewRuns, type CrewWorkspace,
} from "./lib/crew.ts";
import {
  compareActivityThreads, formatCrewStatus, formatThreadStatus, isCompletedOneShot, isLiveSubagent,
  loopScope, redactIds, summarizeFleet, timestampMs,
} from "./lib/format.ts";

const id = z.string().min(1);
const threadSchema = z.object({
  id,
  projectId: id,
  title: z.string().nullable(),
  titleFallback: z.string().nullable(),
});
const subagentSchema = threadSchema.extend({
  projectName: z.string().nullable().optional(),
  status: z.enum(["active", "starting", "stopping", "idle", "error", "pending"]),
  hasPendingInteraction: z.boolean(),
  providerId: z.string(),
  model: z.string().nullish(),
  updatedAt: z.number(),
  visibility: z.enum(["hidden", "visible"]),
  archivedAt: z.number().nullable(),
  preview: z.string().nullable(),
});

const runStatus = z.enum(["running", "succeeded", "failed", "skipped"]);
const automationSchema = z.object({
  id,
  projectId: id,
  name: z.string(),
  enabled: z.boolean(),
  priority: z.number().int().min(1).max(4),
  origin: z.enum(["human", "app", "agent"]),
  trigger: z.discriminatedUnion("triggerType", [
    z.object({ triggerType: z.literal("schedule"), cron: z.string(), timezone: z.string() }),
    z.object({ triggerType: z.literal("interval"), intervalSeconds: z.number().positive() }),
    z.object({ triggerType: z.literal("once"), runAt: z.number() }),
    z.object({ triggerType: z.literal("webhook") }),
  ]),
  execution: z.object({
    mode: z.enum(["agent", "script"]),
    targetThreadId: z.string().nullish(),
    providerId: z.string().nullish(),
    model: z.string().nullish(),
  }),
  createdByThreadId: id.nullable(),
  lastRunThreadId: id.nullable(),
  nextRunAt: z.number().nullable(),
  lastRunAt: z.number().nullable(),
  createdAt: z.number(),
  updatedAt: z.number(),
  runCount: z.number().int().nonnegative(),
  lastRunStatus: runStatus.nullable(),
  lastError: z.string().nullable(),
  pause: z.object({ reason: z.string(), retryAt: z.number().nullish() }).nullish(),
});
const automationReadProblem = z.object({
  id, projectId: id, problem: z.enum(["invalid-stored-data", "missing-agent-prompt"]),
});
const automationList = z.array(z.union([automationReadProblem, automationSchema]));
const automationRunResponse = z.object({ run: z.object({ id, automationId: id, status: runStatus }) });
const automationUpdateResponse = automationSchema.pick({ id: true, projectId: true, enabled: true });
const loopSchema = automationSchema.extend({
  scope: z.enum(["thread", "project", "workspace"]),
  projectName: z.string().nullable().optional(),
  isCompletedOneShot: z.boolean(),
});
const projectList = z.array(z.object({
  id, name: z.string(), kind: z.enum(["personal", "standard"]),
  sources: z.array(z.object({ type: z.string(), path: z.string() })),
}));

const activityInput = z.object({
  threadId: id,
  scope: z.enum(["thread", "project", "all"]).default("thread"),
  includeArchivedChildren: z.boolean().default(false),
  includePreviews: z.boolean().default(true),
});
const activityOutput = z.object({
  thread: threadSchema,
  subagents: z.array(subagentSchema),
  subagentsWarning: z.string().nullable(),
  crewRuns: z.array(externalWorkerRunSchema),
  crewWarning: z.string().nullable(),
  crewCoverage: coverageSchema,
  externalConfig: externalConfigSchema,
  loops: z.array(loopSchema),
  loopsWarning: z.string().nullable(),
  fleet: z.object({
    runningCount: z.number().int().nonnegative(),
    needsInputCount: z.number().int().nonnegative(),
    activeLoopsCount: z.number().int().nonnegative(),
    activeProjectCount: z.number().int().nonnegative(),
    workspaceLiveCount: z.number().int().nonnegative(),
  }),
  fetchedAt: z.number(),
});
const threadAction = {
  input: z.object({ threadId: id }),
  output: z.object({ ok: z.literal(true) }),
};
const loopAction = {
  input: z.object({ projectId: id, automationId: id }),
  output: threadAction.output,
};

export type Activity = z.infer<typeof activityOutput>;
export type ActivityScope = z.infer<typeof activityInput>["scope"];
export type Subagent = z.infer<typeof subagentSchema>;
export type Loop = z.infer<typeof loopSchema>;

export const rpcContract = defineRpcContract({
  activity_get: { input: activityInput, output: activityOutput },
  subagent_send: {
    input: z.object({ threadId: id, text: z.string().trim().min(1).max(4000) }),
    output: threadAction.output,
  },
  subagent_stop: threadAction,
  subagent_archive: threadAction,
  subagent_unarchive: threadAction,
  loop_run: loopAction,
  loop_pause: loopAction,
  loop_resume: loopAction,
});

const CHANGED_TOPIC = "activity-changed";

function loopGroup(loop: Loop): number {
  if (loop.isCompletedOneShot) return 2;
  return loop.enabled ? 0 : 1;
}

function compareLoops(a: Loop, b: Loop): number {
  const group = loopGroup(a);
  const groupOrder = group - loopGroup(b);
  if (groupOrder) return groupOrder;
  if (group === 0) {
    const nextA = timestampMs(a.nextRunAt) ?? Infinity;
    const nextB = timestampMs(b.nextRunAt) ?? Infinity;
    if (nextA !== nextB) return nextA < nextB ? -1 : 1;
  }
  return b.updatedAt - a.updatedAt;
}

export default function plugin(room: RoomPluginApi) {
  const { threads, plugins, projects } = room.sdk;
  const publish = () => room.realtime.publish(CHANGED_TOPIC, { ts: Date.now() });
  const settings = room.settings.define({
    expandedHistoryCount: {
      type: "number", label: "Expanded recent history items",
      description: "How many of the newest finished items start expanded in Recent History (0–10).",
      default: 3,
    },
    autoOpenPanel: {
      type: "select",
      label: "Auto-open side panel",
      description: "Optionally open Subagents & Loops once per new desktop thread without reopening after you close it.",
      options: ["off", "always", "active"],
      experimental_optionLabels: {
        off: "Off (manual open)",
        always: "Every new thread (desktop)",
        active: "Only when activity starts (desktop)",
      },
      default: "off",
    },
    externalMode: {
      type: "select", label: "External worker feed",
      description: "Optionally show external worker runs alongside Cloudroom subagents and loops.",
      options: ["off", "json-folder", "evo-crew"],
      experimental_optionLabels: {
        off: "Off (Cloudroom native only)", "json-folder": "Generic JSON status folder", "evo-crew": "Evo Crew preset",
      },
      default: "off",
    },
    externalRunsDir: {
      type: "string", label: "External runs folder",
      description: "Folder containing *.status.json worker files. For Evo Crew preset, leave blank to use C:\\Workspace\\01_Evo\\data\\crew\\runs.",
      default: "",
    },
    externalLabel: {
      type: "string", label: "External section label",
      description: "Optional custom label for the external workers section (defaults to External Workers or Evo Crew).",
      default: "",
    },
  });

  async function getCrew(
    projectId: string, threadId: string, signal?: AbortSignal, workspace?: CrewWorkspace,
  ): Promise<
    Pick<Activity, "crewRuns" | "crewWarning" | "crewCoverage" | "externalConfig">
  > {
    let externalConfig: Activity["externalConfig"] = { mode: "off", enabled: false, label: "External Workers" };
    try {
      const { directory, ...config } = externalFeedSettings(await settings.get());
      externalConfig = config;
      if (!config.enabled) return { externalConfig, crewRuns: [], crewWarning: null, crewCoverage: "complete" };
      const project = directory && !workspace ? await projects.get({ projectId, signal }).catch(() => null) : null;
      const roots = project?.sources.filter((source) => source.type === "local_path").map((source) => source.path) ?? [];
      const { runs, warning, coverage } = await readCrewRuns(config.mode, directory, threadId, roots, projectId, workspace);
      const hasProjectPaths = workspace ? workspace.projects !== null : project !== null;
      return {
        externalConfig, crewRuns: runs,
        crewCoverage: coverage === "complete" && !hasProjectPaths ? "partial" : coverage,
        crewWarning: warning ?? (hasProjectPaths ? null : workspace
          ? "Some external workers could not be matched to a project."
          : "Project paths are unavailable. Workers linked only by folder may be missing."),
      };
    } catch {
      return {
        externalConfig, crewRuns: [], crewCoverage: "unavailable",
        crewWarning: "External worker settings are unavailable. Refresh activity to try again.",
      };
    }
  }

  const getLoops = async (projectId: string, threadId: string, signal?: AbortSignal): Promise<Pick<Activity, "loops" | "loopsWarning">> => {
    try {
      const parsed = automationList.safeParse(await plugins.callRpc({
        pluginId: "automations",
        method: "automations_list",
        input: { projectId },
        outputSchema: automationList,
        signal,
      }));
      if (!parsed.success || parsed.data.some((loop) => loop.projectId !== projectId)) {
        throw new Error("Unexpected background loop response.");
      }
      const readable = parsed.data.filter((loop): loop is z.infer<typeof automationSchema> => !("problem" in loop));
      const loops = readable.map((loop) => ({
        ...loop,
        scope: loopScope(loop, threadId),
        isCompletedOneShot: isCompletedOneShot(loop),
      })).sort(compareLoops);
      const loopsWarning = readable.length === parsed.data.length ? null : "Some background loops need attention in Cloudroom’s Loops view.";
      return { loops, loopsWarning };
    } catch {
      return { loops: [], loopsWarning: "Background loops are unavailable. Refresh activity to try again." };
    }
  };

  async function getWorkspaceLoops(
    projectId: string, threadId: string, projectNames: ReadonlyMap<string, string> | null, signal?: AbortSignal,
  ): Promise<Pick<Activity, "loops" | "loopsWarning">> {
    const projectIds = projectNames ? [...projectNames.keys()].slice(0, 20) : [projectId];
    const loops: Loop[] = [];
    let loopsWarning = projectNames ? null : "The project list is unavailable. Only loops from this project are shown.";
    for (let offset = 0; offset < projectIds.length; offset += 4) {
      const batch = await Promise.all(projectIds.slice(offset, offset + 4).map(async (id) => {
        const result = await getLoops(id, threadId, signal);
        return {
          loopsWarning: result.loopsWarning,
          loops: result.loops.map((loop): Loop => ({
            ...loop, scope: id === projectId ? loop.scope : "workspace", projectName: projectNames?.get(id) ?? null,
          })),
        };
      }));
      for (const result of batch) {
        loops.push(...result.loops);
        if (result.loopsWarning) loopsWarning ??= "Some background loops are unavailable. Refresh activity to try again.";
      }
    }
    return { loops: loops.sort(compareLoops), loopsWarning };
  }

  const workspaceQuery = { archived: false, includeHidden: false, limit: 120 };
  const getActivity = async (
    { threadId, scope, includeArchivedChildren, includePreviews }: z.infer<typeof activityInput>,
    signal?: AbortSignal,
  ): Promise<Activity> => {
    const all = scope === "all";
    const childQuery = all ? { includeHidden: false, signal } : { parentThreadId: threadId, includeHidden: true, signal };
    const open = threads.list(all ? { ...workspaceQuery, signal } : { ...childQuery, archived: false, limit: 100 }).catch(() => null);
    const projectListRequest = all
      ? projects.list({ hidden: false, signal }).then((result) => projectList.parse(result).filter((project) => project.kind === "standard"))
        .catch(() => null)
      : Promise.resolve(null);
    const threadRequest = threads.get({ threadId, signal }).then((result) =>
      threadSchema.parse("thread" in result ? result.thread : result));
    const sources = Promise.all([threadRequest, projectListRequest]).then(async ([thread, visibleProjects]) => {
      const names = visibleProjects ? new Map(visibleProjects.map(({ id, name }) => [id, name])) : null;
      const crew = all ? open.then((items) => getCrew(thread.projectId, threadId, signal, {
        projects: visibleProjects, threadProjects: new Map((items ?? []).map((item) => [item.id, item.projectId])),
      })) : getCrew(thread.projectId, threadId, signal);
      const [crewData, loopData] = await Promise.all([
        crew,
        all ? getWorkspaceLoops(thread.projectId, threadId, names, signal) : getLoops(thread.projectId, threadId, signal),
      ]);
      return { thread, names, ...crewData, ...loopData };
    });
    const [children, archived, current] = await Promise.all([
      open,
      includeArchivedChildren ? threads.list({ ...childQuery, archived: true, limit: 50 }).catch(() => null) : [],
      sources,
    ]);
    const { names, ...activity } = current;
    const sorted = [...new Map([...(archived ?? []), ...(children ?? [])].map((child) => [child.id, child])).values()]
      .filter((child) => !all || child.id !== threadId).sort(compareActivityThreads);
    if (all) sorted.length = Math.min(sorted.length, 60);
    const candidates = includePreviews ? sorted.filter((child) => child.archivedAt == null).slice(0, 10) : [];
    const previews = new Map<string, string | null>();
    for (let offset = 0; offset < candidates.length; offset += 4) {
      await Promise.allSettled(candidates.slice(offset, offset + 4).map(async (child) => {
        const { partialOutput, output } = await threads.output({ threadId: child.id, signal });
        previews.set(child.id, (partialOutput?.trim() || output?.trim())?.slice(0, 220).trimEnd() || null);
      }));
    }
    const subagents = sorted.map((child) => subagentSchema.parse({
      ...child, projectName: all ? names?.get(child.projectId) ?? null : null, preview: previews.get(child.id) ?? null,
    }));
    const subagentsWarning = children === null || archived === null
      ? `Some ${all ? "threads" : "subagents"} are unavailable. Refresh activity to try again.`
      : all && !names ? "Project names are unavailable. Refresh activity to try again." : null;
    const crewRuns = activity.crewRuns.filter((run) => scope !== "thread" || run.scope === "thread");
    const loops = activity.loops.filter((loop) => scope !== "thread" || loop.scope === "thread");
    const fleet = summarizeFleet(subagents, crewRuns, loops);
    const workspaceLiveCount = scope === "thread" && includePreviews &&
        !fleet.runningCount && !fleet.needsInputCount && !fleet.activeLoopsCount
      ? (await threads.list({ ...workspaceQuery, signal }).catch(() => [])).filter((item) =>
        item.id !== threadId && item.projectId !== activity.thread.projectId && isLiveSubagent(item)).length
      : 0;
    return {
      ...activity, subagents, subagentsWarning, crewRuns, loops, fleet: { ...fleet, workspaceLiveCount }, fetchedAt: Date.now(),
    };
  };

  const changeThread = async (method: "stop" | "archive" | "unarchive", threadId: string) => {
    await threads[method]({ threadId });
    publish();
    return { ok: true } as const;
  };

  const changeLoop = async (method: "automations_run" | "automations_pause" | "automations_resume",
    input: z.infer<typeof loopAction.input>) => {
    const request = { pluginId: "automations", method, input };
    if (method === "automations_run") {
      const { run } = automationRunResponse.parse(await plugins.callRpc({ ...request, outputSchema: automationRunResponse }));
      if (run.automationId !== input.automationId) throw new Error("Unexpected background loop run.");
    } else {
      const loop = automationUpdateResponse.parse(await plugins.callRpc({ ...request, outputSchema: automationUpdateResponse }));
      if (loop.id !== input.automationId || loop.projectId !== input.projectId || loop.enabled !== (method === "automations_resume")) {
        throw new Error("Unexpected background loop update.");
      }
    }
    publish();
    return { ok: true } as const;
  };

  room.rpc.register(rpcContract, {
    activity_get: (input) => getActivity(input),
    subagent_send: async ({ threadId, text }) => {
      await threads.send({ threadId, mode: "auto", input: [{ type: "text", text, mentions: [] }] });
      publish();
      return { ok: true } as const;
    },
    subagent_stop: ({ threadId }) => changeThread("stop", threadId),
    subagent_archive: ({ threadId }) => changeThread("archive", threadId),
    subagent_unarchive: ({ threadId }) => changeThread("unarchive", threadId),
    loop_run: (input) => changeLoop("automations_run", input),
    loop_pause: (input) => changeLoop("automations_pause", input),
    loop_resume: (input) => changeLoop("automations_resume", input),
  });

  const usage = "room-cli thread-activity show [threadId] [--all] [--include-archived] [--json]";
  const summary = "Inspect a thread's subagents, background loops, and optional external workers";
  room.cli.register({
    name: "thread-activity",
    summary,
    commands: [{ name: "show", summary, usage }],
    async run([command, ...args], context) {
      if (!command || command === "help" || command === "--help" || args.includes("--help")) {
        return { exitCode: 0, stdout: usage };
      }
      const ids = args.filter((arg) => !arg.startsWith("-"));
      const flags = args.filter((arg) => arg.startsWith("-"));
      if (command !== "show" || ids.length > 1 ||
          flags.some((flag) => flag !== "--json" && flag !== "--include-archived" && flag !== "--all")) {
        return { exitCode: 1, stderr: usage };
      }
      const threadId = ids[0] ?? context.threadId ?? process.env.ROOM_THREAD_ID;
      const all = flags.includes("--all");
      const input = activityInput.safeParse({
        threadId: threadId?.trim(), scope: all ? "all" : "thread",
        includeArchivedChildren: flags.includes("--include-archived"),
      });
      if (!input.success) {
        return { exitCode: 1, stderr: "Provide a thread ID or run from a Cloudroom thread." };
      }
      const activity = await getActivity(input.data, context.signal);
      if (flags.includes("--json")) return { exitCode: 0, stdout: JSON.stringify(activity) };
      const { thread, subagents, subagentsWarning, crewRuns, crewWarning, crewCoverage, externalConfig, loops, loopsWarning } = activity;
      return {
        exitCode: 0,
        stdout: [
          all ? "All projects" : redactIds(thread.title || thread.titleFallback || "Thread activity"),
          "",
          `${all ? "Threads" : "Subagents"} (${subagents.length})`,
          ...(subagentsWarning ? [subagentsWarning] : []),
          ...subagents.map((child) =>
            `  ${redactIds(child.title || child.titleFallback || (all ? "Untitled thread" : "Untitled subagent"))}${child.projectName ? " · " + redactIds(child.projectName) : ""} · ${formatThreadStatus(child.status, child.hasPendingInteraction)}${child.archivedAt === null ? "" : " · Archived"}`),
          ...(externalConfig.enabled ? ["", `${externalConfig.label} (${crewRuns.length})`] : []),
          ...(crewWarning ? [crewWarning] : []),
          ...(externalConfig.enabled && crewCoverage === "partial" ? ["Some external runs may be missing."] : []),
          ...crewRuns.map((run) =>
            `  ${run.title} · ${run.projectName ? redactIds(run.projectName) : run.scope === "thread" ? "This thread" : run.scope === "project" ? "Project" : "Workspace"} · ${formatCrewStatus(run.state, run.outcome)}`),
          "",
          `Background loops (${loops.length})`,
          ...(loopsWarning ? [loopsWarning] : []),
          ...loops.map((loop) =>
            `  ${redactIds(loop.name)} · ${loop.projectName ? redactIds(loop.projectName) : loop.scope === "thread" ? "This thread" : loop.scope === "project" ? "Project" : "Workspace"} · ${loop.lastRunStatus === "running" ? "Running" : loop.isCompletedOneShot ? "Completed" : loop.enabled ? "Active" : "Paused"}`),
        ].join("\n"),
      };
    },
  });

  let crewWatcher: FSWatcher | undefined;
  let crewTimer: ReturnType<typeof setTimeout> | undefined;
  let disposed = false;
  let settingsChanged = false;
  function watchCrew(directory: string) {
    crewWatcher?.close();
    crewWatcher = undefined;
    clearTimeout(crewTimer);
    const dir = directory.trim();
    if (disposed || !dir) return;
    try {
      if (!lstatSync(dir).isDirectory()) return;
      const watcher = watch(dir, (_event, filename) => {
        if (crewWatcher !== watcher || (filename && !/\.(?:status\.json|md|diff)$/i.test(filename))) return;
        clearTimeout(crewTimer);
        crewTimer = setTimeout(publish, 300);
      });
      crewWatcher = watcher;
      watcher.on("error", () => {
        watcher.close();
        if (crewWatcher === watcher) crewWatcher = undefined;
      });
    } catch {
      // Disabled or missing folders are valid. The reader reports other access errors.
    }
  }
  settings.onChange((values) => {
    if (disposed) return;
    settingsChanged = true;
    watchCrew(externalFeedSettings(values).directory);
    publish();
  });
  void settings.get().then((values) => {
    if (!disposed && !settingsChanged) watchCrew(externalFeedSettings(values).directory);
  }).catch(() => room.log.warn("External worker settings are unavailable."));

  let timer: ReturnType<typeof setTimeout> | undefined;
  let unsubscribe: (() => void) | undefined;
  if (typeof room.sdk.subscribe === "function") {
    try {
      unsubscribe = room.sdk.subscribe({
        event: "thread:changed",
        callback: () => {
          clearTimeout(timer);
          timer = setTimeout(publish, 250);
        },
      });
    } catch {
      room.log.warn("Thread activity realtime subscription is unavailable.");
    }
  }
  room.onDispose(() => {
    disposed = true;
    crewWatcher?.close();
    clearTimeout(crewTimer);
    unsubscribe?.();
    clearTimeout(timer);
  });
}
