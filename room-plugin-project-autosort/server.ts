// room-plugin-project-autosort backend. Reorders `sidebar.sectionOrder` by live thread activity.
import { defineRpcContract, type RoomPluginApi } from "@cloudroom-dev/plugin-sdk";
import { z } from "zod";
import {
  SORT_MODES,
  computeProjectOrder,
  detectManualReorder,
  isAutoLiftCandidate,
  mergePinnedList,
  ordersEqual,
  parseLockedList,
  singleLiftToTopId,
  updateActiveHoldMap,
  type ProjectSummary,
  type SortMode,
  type ThreadSummary,
} from "./lib/sort.ts";

const SECTION_ORDER_KEY = "sidebar.sectionOrder";
const AUTO_LIFT_KEY = "sidebar.autoLiftActiveProjects";
const PAUSED_KEY = "paused";
const PAUSED_REASON_KEY = "pausedReason";
const PINNED_KEY = "pinnedProjectIds";
const LAST_WRITTEN_KEY = "lastWrittenProjectIds";
const LAST_RUN_KEY = "lastRun";
const CHANGED_TOPIC = "autosort-changed";
const STARTUP_DELAY_MS = 500;
const DEFAULT_DEBOUNCE_MS = 1500;
const MAX_DEBOUNCE_MS = 60_000;
const DEFAULT_COOLDOWN_SEC = 90;
const MAX_COOLDOWN_SEC = 600;
const HOLD_TIMER_SLACK_MS = 25;
const THREAD_LIMIT = 500;
const MAX_PINS = 100;
const MAX_TRACKED_PROJECTS = 2000;
const PROJECT_ID_PATTERN = /^[A-Za-z0-9_-]+$/;

export const projectIdSchema = z.string().min(1).max(128).regex(PROJECT_ID_PATTERN);
const isProjectId = (value: unknown): value is string => projectIdSchema.safeParse(value).success;

const rankedProjectSchema = z.object({
  id: z.string(),
  name: z.string(),
  runningCount: z.number(),
  latestActivityAt: z.number(),
});
const pinOutputSchema = z.object({ pinnedProjectIds: z.array(z.string()), changed: z.boolean() });

export const rpcContract = defineRpcContract({
  autosort_status: {
    input: z.null(),
    output: z.object({
      active: z.boolean(),
      enabled: z.boolean(),
      paused: z.boolean(),
      pausedReason: z.enum(["user", "manual-reorder"]).nullable(),
      mode: z.enum(["running-first", "last-active", "last-created"]),
      lockedTop: z.array(z.string()),
      pinnedProjectIds: z.array(z.string()),
      demoteCooldownSec: z.number(),
      yieldOnManualDrag: z.boolean(),
      autoLiftConflict: z.boolean(),
      lastSortedAt: z.number().nullable(),
      lastOrder: z.array(z.string()),
      heldCount: z.number(),
    }),
  },
  autosort_run: {
    input: z.null(),
    output: z.object({ changed: z.boolean(), order: z.array(z.string()), projects: z.array(rankedProjectSchema) }),
  },
  autosort_pause: { input: z.null(), output: z.object({ paused: z.literal(true) }) },
  autosort_resume: { input: z.null(), output: z.object({ paused: z.literal(false), changed: z.boolean() }) },
  autosort_pin: { input: z.strictObject({ projectId: projectIdSchema }), output: pinOutputSchema },
  autosort_unpin: { input: z.strictObject({ projectId: projectIdSchema }), output: pinOutputSchema },
});

type RankedProject = z.infer<typeof rankedProjectSchema>;
type SortTrigger = "auto" | "manual";
type SortRun = { changed: boolean; order: string[]; projects: RankedProject[]; yieldedToManualDrag?: boolean };
type LastRun = { sortedAt: number; order: string[] };
type PausedReason = "user" | "manual-reorder";

/** A stale `expectedRevision` write. The host's error shape is not typed, so accept the common forms. */
export function isRevisionConflict(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  const e = error as { status?: unknown; statusCode?: unknown; code?: unknown; message?: unknown };
  if (e.status === 409 || e.statusCode === 409) return true;
  const text = `${typeof e.code === "string" ? e.code : ""} ${typeof e.message === "string" ? e.message.slice(0, 500) : ""}`;
  return /\b409\b|conflict|stale revision|revision mismatch|expectedRevision/i.test(text);
}

const asMode = (value: unknown): SortMode =>
  SORT_MODES.includes(value as SortMode) ? (value as SortMode) : "running-first";

const asDebounce = (value: unknown): number =>
  typeof value === "number" && Number.isFinite(value)
    ? Math.min(Math.max(Math.round(value), 0), MAX_DEBOUNCE_MS)
    : DEFAULT_DEBOUNCE_MS;

const asCooldownSec = (value: unknown): number =>
  typeof value === "number" && Number.isFinite(value)
    ? Math.min(Math.max(Math.round(value), 0), MAX_COOLDOWN_SEC)
    : DEFAULT_COOLDOWN_SEC;

const asReason = (value: unknown): PausedReason | null =>
  value === "user" || value === "manual-reorder" ? value : null;

/** KV id lists are re-validated on read: strings of the id shape, de-duplicated, capped. */
const asIdList = (value: unknown, cap: number): string[] =>
  Array.isArray(value) ? [...new Set(value.filter(isProjectId))].slice(0, cap) : [];

const optNum = (value: unknown): number | undefined => (typeof value === "number" ? value : undefined);
const optNullNum = (value: unknown): number | null | undefined =>
  typeof value === "number" || value === null ? value : undefined;

export default async function plugin(room: RoomPluginApi) {
  const settings = room.settings.define({
    enabled: {
      type: "boolean",
      label: "Auto-sort projects",
      description: "Automatically reorder visible sidebar projects when thread activity changes.",
      default: true,
    },
    mode: {
      type: "select",
      label: "Sort mode",
      options: ["running-first", "last-active", "last-created"],
      experimental_optionLabels: {
        "running-first": "Running first, then last active",
        "last-active": "Most recently active thread",
        "last-created": "Most recently started thread",
      },
      default: "running-first",
    },
    lockedTopProjects: {
      type: "string",
      label: "Pin projects to top",
      description: "Optional comma-separated project names or IDs to keep locked at the top in order.",
      default: "",
    },
    debounceMs: {
      type: "number",
      label: "Debounce delay (ms)",
      description: "Wait time after thread activity before reordering to keep the sidebar calm.",
      default: DEFAULT_DEBOUNCE_MS,
    },
    demoteCooldownSec: {
      type: "number",
      label: "Demote cooldown (seconds)",
      description: "Keep a recently finished project near the top for this many seconds before sinking it.",
      default: DEFAULT_COOLDOWN_SEC,
    },
    yieldOnManualDrag: {
      type: "boolean",
      label: "Pause after manual drag",
      description: "Automatically pause sorting if you manually drag projects into a custom order.",
      default: true,
    },
  });

  const kv = room.storage.kv;
  const initial = await settings.get();
  let enabled = initial.enabled !== false;
  let mode = asMode(initial.mode);
  let lockedTop = parseLockedList(String(initial.lockedTopProjects ?? ""));
  let debounceMs = asDebounce(initial.debounceMs);
  let cooldownSec = asCooldownSec(initial.demoteCooldownSec);
  let yieldOnManualDrag = initial.yieldOnManualDrag !== false;
  let paused = (await kv.get<boolean>(PAUSED_KEY)) === true;
  let pausedReason: PausedReason | null = paused ? (asReason(await kv.get(PAUSED_REASON_KEY)) ?? "user") : null;
  let pinnedProjectIds = asIdList(await kv.get(PINNED_KEY), MAX_PINS);
  let lastWrittenProjectIds = asIdList(await kv.get(LAST_WRITTEN_KEY), MAX_TRACKED_PROJECTS);
  const initialLastRun = await kv.get<LastRun>(LAST_RUN_KEY);
  let lastSortedAt = typeof initialLastRun?.sortedAt === "number" ? initialLastRun.sortedAt : 0;
  /** projectId → epoch ms until which a recently running project keeps its running-tier slot (memory only). */
  let activeHoldUntil: Record<string, number> = {};
  let runningIds = new Set<string>();
  let autoLiftConflict = false;
  let autoLiftConflictLogged = false;
  let disposed = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let holdTimer: ReturnType<typeof setTimeout> | null = null;
  let syncQueued = false;
  let chain: Promise<unknown> = Promise.resolve();

  const isActive = () => enabled && !paused && !disposed;

  const publishChanged = () => {
    if (disposed) return;
    try {
      room.realtime.publish(CHANGED_TOPIC, { ts: Date.now() });
    } catch (error) {
      room.log.warn(`realtime publish failed: ${error instanceof Error ? error.message.slice(0, 200) : "unknown"}`);
    }
  };

  /** One sort at a time: every run waits for the previous one to settle. */
  const serialize = <T>(fn: () => Promise<T>): Promise<T> => {
    const run = chain.then(fn, fn);
    chain = run.catch(() => undefined);
    return run;
  };

  const readState = async () => {
    const [projectList, threadList, prefs] = await Promise.all([
      room.sdk.projects.list(),
      room.sdk.threads.list({ archived: false, includeHidden: false, limit: THREAD_LIMIT }),
      room.sdk.system.uiPreferences.list(),
    ]);
    const projects: ProjectSummary[] = projectList.map((p) => ({
      id: p.id,
      name: p.name,
      createdAt: optNum(p.createdAt),
      updatedAt: optNum(p.updatedAt),
    }));
    const threads: ThreadSummary[] = threadList.map((t) => ({
      id: t.id,
      projectId: t.projectId,
      status: t.status,
      hasPendingInteraction: t.hasPendingInteraction === true,
      lastActivityAt: optNullNum(t.lastActivityAt),
      updatedAt: optNullNum(t.updatedAt),
      createdAt: optNullNum(t.createdAt),
      archivedAt: optNullNum(t.archivedAt),
      visibility: typeof t.visibility === "string" ? t.visibility : null,
    }));
    const prefMap = prefs.preferences as Record<string, { value?: unknown; revision?: unknown } | undefined> | undefined;
    const entry = prefMap?.[SECTION_ORDER_KEY];
    const currentOrder = Array.isArray(entry?.value) ? entry.value.filter((v): v is string => typeof v === "string") : [];
    const revision = typeof entry?.revision === "number" ? entry.revision : 0;
    const autoLiftEnabled = prefMap?.[AUTO_LIFT_KEY]?.value === true;
    autoLiftConflict = autoLiftEnabled;
    if (!autoLiftEnabled) autoLiftConflictLogged = false;
    return { projects, threads, currentOrder, revision, autoLiftEnabled };
  };

  const clearTimer = () => {
    if (timer) clearTimeout(timer);
    timer = null;
  };

  const clearHoldTimer = () => {
    if (holdTimer) clearTimeout(holdTimer);
    holdTimer = null;
  };

  /** Stop and persist; never writes the sidebar, so the user's drag stays. */
  const yieldToManualDrag = async () => {
    paused = true;
    pausedReason = "manual-reorder";
    clearTimer();
    clearHoldTimer();
    await kv.set(PAUSED_KEY, true);
    await kv.set(PAUSED_REASON_KEY, pausedReason);
    room.log.info("paused: manual project drag detected");
    publishChanged();
  };

  const sortOnce = async (trigger: SortTrigger): Promise<SortRun> => {
    for (let attempt = 0; ; attempt += 1) {
      const state = await readState();
      // Runs on every attempt, so a 409 caused by the user's drag is caught before the retry.
      if (
        trigger === "auto" &&
        yieldOnManualDrag &&
        lastWrittenProjectIds.length >= 2 &&
        detectManualReorder(lastWrittenProjectIds, state.currentOrder)
      ) {
        const liftedId = state.autoLiftEnabled ? singleLiftToTopId(lastWrittenProjectIds, state.currentOrder) : null;
        if (liftedId !== null && isAutoLiftCandidate(liftedId, state.threads, lastSortedAt)) {
          if (!autoLiftConflictLogged) {
            autoLiftConflictLogged = true;
            room.log.warn(
              'ignoring single-project lift caused by Cloudroom "Auto-lift active projects" (Settings -> Appearance); disable it to avoid competing writes',
            );
          }
        } else {
          if (!disposed) await yieldToManualDrag();
          return { changed: false, order: state.currentOrder, projects: [], yieldedToManualDrag: true };
        }
      }

      const now = Date.now();
      const cooldownMs = cooldownSec * 1000;
      const base = {
        mode,
        lockedTop: mergePinnedList(pinnedProjectIds, lockedTop),
        currentSectionOrder: state.currentOrder,
        now,
        demoteCooldownMs: cooldownMs,
      };
      // Pass 1 reads who runs now. A project seen running last time that has stopped starts its
      // cooldown at this observation, not at its last observed start.
      const probe = computeProjectOrder(state.projects, state.threads, { ...base, recentActiveUntil: activeHoldUntil });
      const seeded = { ...activeHoldUntil };
      for (const id of runningIds) {
        if (cooldownMs > 0 && Object.hasOwn(probe.metrics, id) && probe.metrics[id].runningCount === 0) seeded[id] = now + cooldownMs;
      }
      const hold = updateActiveHoldMap(seeded, probe.metrics, now, cooldownMs);
      const result = computeProjectOrder(state.projects, state.threads, { ...base, recentActiveUntil: hold.next });

      const names = new Map(state.projects.map((p) => [p.id, p.name]));
      const projects = result.orderedProjectIds.map((id) => ({
        id,
        name: names.get(id) ?? id,
        runningCount: result.metrics[id].runningCount,
        latestActivityAt: result.metrics[id].latestActivityAt,
      }));
      const order = result.nextSectionOrder;
      let changed = false;
      if (!ordersEqual(state.currentOrder, order)) {
        if (disposed) return { changed: false, order: state.currentOrder, projects };
        try {
          await room.sdk.system.uiPreferences.set({ key: SECTION_ORDER_KEY, value: order, expectedRevision: state.revision });
          changed = true;
        } catch (error) {
          if (attempt === 0 && isRevisionConflict(error)) {
            room.log.info("sidebar order changed underneath us; re-reading and retrying once");
            continue;
          }
          throw error;
        }
      }
      if (disposed) return { changed, order, projects };

      activeHoldUntil = hold.next;
      runningIds = new Set(result.orderedProjectIds.filter((id) => result.metrics[id].runningCount > 0));
      clearHoldTimer();
      if (hold.nextExpiryAt !== null && isActive()) {
        holdTimer = setTimeout(() => {
          holdTimer = null;
          scheduleSync(0);
        }, Math.max(hold.nextExpiryAt - Date.now(), 0) + HOLD_TIMER_SLACK_MS);
      }
      lastWrittenProjectIds = result.orderedProjectIds.slice(0, MAX_TRACKED_PROJECTS);
      await kv.set(LAST_WRITTEN_KEY, lastWrittenProjectIds);
      lastSortedAt = Date.now();
      const lastRun: LastRun = { sortedAt: lastSortedAt, order };
      await kv.set(LAST_RUN_KEY, lastRun);
      if (changed) room.log.info(`sidebar reordered: ${result.orderedProjectIds.length} projects`);
      publishChanged();
      return { changed, order, projects };
    }
  };

  /** Explicit sort (`now`, resume): never yields, and its result becomes the new drag baseline. */
  const runNow = () =>
    serialize(async () => {
      if (pausedReason === "manual-reorder") {
        pausedReason = "user"; // still paused; `now` sorts once and does not resume
        await kv.set(PAUSED_REASON_KEY, pausedReason);
      }
      const r = await sortOnce("manual");
      return { changed: r.changed, order: r.order, projects: r.projects };
    });

  function scheduleSync(delayMs = debounceMs) {
    if (!isActive()) return;
    clearTimer();
    timer = setTimeout(() => {
      timer = null;
      if (syncQueued || !isActive()) return; // a queued sync will read fresh state anyway
      syncQueued = true;
      serialize(async () => {
        syncQueued = false;
        if (!isActive()) return;
        await sortOnce("auto");
      }).catch((error: unknown) => {
        room.log.warn(`autosort failed: ${error instanceof Error ? error.message.slice(0, 300) : "unknown error"}`);
      });
    }, delayMs);
  }

  const heldCount = () => {
    const now = Date.now();
    let count = 0;
    for (const [id, until] of Object.entries(activeHoldUntil)) if (until > now && !runningIds.has(id)) count += 1;
    return count;
  };

  const status = async () => {
    const [last, prefs] = await Promise.all([
      kv.get<LastRun>(LAST_RUN_KEY),
      room.sdk.system.uiPreferences.list().catch(() => null),
    ]);
    if (prefs) {
      const prefMap = prefs.preferences as Record<string, { value?: unknown } | undefined> | undefined;
      autoLiftConflict = prefMap?.[AUTO_LIFT_KEY]?.value === true;
    }
    return {
      active: isActive(),
      enabled,
      paused,
      pausedReason: paused ? (pausedReason ?? "user") : null,
      mode,
      lockedTop,
      pinnedProjectIds: [...pinnedProjectIds],
      demoteCooldownSec: cooldownSec,
      yieldOnManualDrag,
      autoLiftConflict,
      lastSortedAt: typeof last?.sortedAt === "number" ? last.sortedAt : null,
      lastOrder: Array.isArray(last?.order) ? last.order : [],
      heldCount: heldCount(),
    };
  };

  const pause = async () => {
    paused = true;
    pausedReason = "user";
    clearTimer();
    clearHoldTimer();
    await kv.set(PAUSED_KEY, true);
    await kv.set(PAUSED_REASON_KEY, pausedReason);
    publishChanged();
    return { paused: true as const };
  };

  const resume = async () => {
    paused = false;
    pausedReason = null;
    await kv.set(PAUSED_KEY, false);
    await kv.set(PAUSED_REASON_KEY, null);
    let changed = false;
    if (enabled) changed = (await runNow()).changed;
    else {
      lastWrittenProjectIds = []; // nothing sorted: the next automatic sort sets a fresh baseline
      await kv.set(LAST_WRITTEN_KEY, lastWrittenProjectIds);
    }
    publishChanged();
    return { paused: false as const, changed };
  };

  const setPin = (projectId: string, pin: boolean) =>
    serialize(async () => {
      if (!isProjectId(projectId)) throw new Error("invalid projectId");
      const has = pinnedProjectIds.includes(projectId);
      if (pin === has) return { pinnedProjectIds: [...pinnedProjectIds], changed: false };
      if (pin) {
        if (pinnedProjectIds.length >= MAX_PINS) throw new Error(`at most ${MAX_PINS} pinned projects`);
        const known = await room.sdk.projects.list();
        if (!known.some((p) => p.id === projectId)) throw new Error("unknown projectId");
        pinnedProjectIds = [...pinnedProjectIds, projectId];
      } else pinnedProjectIds = pinnedProjectIds.filter((id) => id !== projectId);
      await kv.set(PINNED_KEY, pinnedProjectIds);
      publishChanged();
      scheduleSync(0);
      return { pinnedProjectIds: [...pinnedProjectIds], changed: true };
    });

  settings.onChange((next) => {
    const wasEnabled = enabled;
    enabled = next.enabled !== false;
    mode = asMode(next.mode);
    lockedTop = parseLockedList(String(next.lockedTopProjects ?? ""));
    debounceMs = asDebounce(next.debounceMs);
    cooldownSec = asCooldownSec(next.demoteCooldownSec);
    yieldOnManualDrag = next.yieldOnManualDrag !== false;
    // Turning auto-sort back on is an explicit ask to sort, not a drag to yield to.
    if (enabled && !wasEnabled) lastWrittenProjectIds = [];
    if (isActive()) scheduleSync();
    else {
      clearTimer();
      clearHoldTimer();
    }
  });

  room.rpc.register(rpcContract, {
    autosort_status: () => status(),
    autosort_run: () => runNow(),
    autosort_pause: () => pause(),
    autosort_resume: () => resume(),
    autosort_pin: ({ projectId }) => setPin(projectId, true),
    autosort_unpin: ({ projectId }) => setPin(projectId, false),
  });

  const help = [
    "Usage:",
    "  room-cli project-autosort status [--json]",
    "  room-cli project-autosort now [--json]",
    "  room-cli project-autosort pause [--json]",
    "  room-cli project-autosort resume [--json]",
    "  room-cli project-autosort pin <projectId> [--json]",
    "  room-cli project-autosort unpin <projectId> [--json]",
  ].join("\n");
  const iso = (ms: number) => (ms > 0 ? new Date(ms).toISOString() : "never");

  room.cli.register({
    name: "project-autosort",
    summary: "Sort sidebar projects by live thread activity",
    commands: [
      { name: "status", summary: "Show whether auto-sort is active, the mode and the last order", usage: "room-cli project-autosort status [--json]" },
      { name: "now", summary: "Sort the sidebar now (even when paused) and list the ranking", usage: "room-cli project-autosort now [--json]" },
      { name: "pause", summary: "Pause automatic sorting without changing settings", usage: "room-cli project-autosort pause [--json]" },
      { name: "resume", summary: "Resume automatic sorting and sort once", usage: "room-cli project-autosort resume [--json]" },
      { name: "pin", summary: "Pin a project to the top by id", usage: "room-cli project-autosort pin <projectId> [--json]" },
      { name: "unpin", summary: "Unpin a project by id", usage: "room-cli project-autosort unpin <projectId> [--json]" },
    ],
    async run(argv) {
      const asJson = argv.includes("--json");
      const args = argv.filter((a) => a !== "--json");
      const [sub] = args;
      const ok = (val: unknown, text: string) => ({ exitCode: 0, stdout: asJson ? JSON.stringify(val) : text });

      if (!sub || sub === "help" || sub === "--help") return { exitCode: 0, stdout: help };
      if (sub === "pin" || sub === "unpin") {
        if (args.length !== 2 || !isProjectId(args[1])) return { exitCode: 1, stderr: `Invalid project id.\n${help}` };
        try {
          const r = await setPin(args[1], sub === "pin");
          const verb = sub === "pin" ? "Pinned" : "Unpinned";
          return ok(r, `${r.changed ? verb : "No change"}. Pinned to top: ${r.pinnedProjectIds.join(", ") || "none"}`);
        } catch (error) {
          const msg = error instanceof Error && error.message === "unknown projectId" ? "Unknown project id." : "Pin failed.";
          return { exitCode: 1, stderr: msg };
        }
      }
      if (args.length !== 1) return { exitCode: 1, stderr: help };
      if (sub === "status") {
        const s = await status();
        const state = s.active ? "active" : s.paused ? (s.pausedReason === "manual-reorder" ? "paused (manual drag)" : "paused") : "disabled";
        const lines = [
          `Project Autosort: ${state} (mode ${s.mode})`,
          `Pinned to top: ${s.pinnedProjectIds.length ? s.pinnedProjectIds.join(", ") : "none"}`,
          `Locked by setting: ${s.lockedTop.length ? s.lockedTop.join(", ") : "none"}`,
          `Demote cooldown: ${s.demoteCooldownSec}s (${s.heldCount} cooling down)`,
          `Last sorted: ${s.lastSortedAt ? iso(s.lastSortedAt) : "never"}`,
        ];
        if (s.autoLiftConflict) {
          lines.push('Conflict: Cloudroom "Auto-lift active projects" (Settings -> Appearance) is enabled; turn it off to avoid competing writes.');
        }
        return ok(s, lines.join("\n"));
      }
      if (sub === "now") {
        const r = await runNow();
        const lines = r.projects.map(
          (p, i) => `${i + 1}. ${p.name}  running=${p.runningCount}  last=${iso(p.latestActivityAt)}`,
        );
        return ok(r, [r.changed ? "Sidebar reordered." : "Sidebar already in order.", ...lines].join("\n"));
      }
      if (sub === "pause") return ok(await pause(), "Project Autosort paused.");
      if (sub === "resume") {
        const r = await resume();
        return ok(r, r.changed ? "Project Autosort resumed; sidebar reordered." : "Project Autosort resumed.");
      }
      return { exitCode: 1, stderr: help };
    },
  });

  let unsubscribe: (() => void) | null = null;
  try {
    unsubscribe = room.sdk.subscribe({ event: "thread:changed", callback: () => scheduleSync() });
  } catch (error) {
    room.log.warn(`thread:changed subscription unavailable: ${error instanceof Error ? error.message.slice(0, 200) : "unknown"}`);
  }

  scheduleSync(STARTUP_DELAY_MS);

  room.onDispose(() => {
    disposed = true;
    clearTimer();
    clearHoldTimer();
    try {
      unsubscribe?.();
    } catch {
      // already gone
    }
  });
}
