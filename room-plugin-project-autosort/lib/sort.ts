// Pure sorting engine for Project Autosort. No imports: runs under `node --experimental-strip-types`.

export type SortMode = "running-first" | "last-active" | "last-created";

export const SORT_MODES: readonly SortMode[] = ["running-first", "last-active", "last-created"];

export type ProjectSummary = { id: string; name: string; createdAt?: number; updatedAt?: number };

export type ThreadSummary = {
  id: string;
  projectId: string;
  status: string;
  hasPendingInteraction?: boolean;
  lastActivityAt?: number | null;
  updatedAt?: number | null;
  createdAt?: number | null;
  archivedAt?: number | null;
  visibility?: string | null;
};

export type ProjectMetrics = {
  runningCount: number;
  latestActivityAt: number;
  latestCreatedAt: number;
  lockedIndex: number;
};

export type ProjectOrderResult = {
  orderedProjectIds: string[];
  nextSectionOrder: string[];
  metrics: Record<string, ProjectMetrics>;
};

const PROJECT_PREFIX = "project:";

/** Comma- or newline-separated ids/names → trimmed, lowercased, non-empty entries. */
export function parseLockedList(raw: string): string[] {
  return raw
    .split(/[,\r\n]+/)
    .map((entry) => entry.trim().toLowerCase())
    .filter((entry) => entry.length > 0);
}

export function isActiveStatus(status: string, hasPendingInteraction?: boolean): boolean {
  return status === "active" || status === "starting" || status === "stopping" || Boolean(hasPendingInteraction);
}

export function ordersEqual(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) if (a[i] !== b[i]) return false;
  return true;
}

const num = (value: number | null | undefined): number =>
  typeof value === "number" && Number.isFinite(value) ? value : 0;

/** Ordered, de-duplicated union of right-click/CLI pins (ids, lowercased to match `lockedTop`) and the `lockedTopProjects` setting. */
export function mergePinnedList(pinnedProjectIds: readonly string[], lockedTop: readonly string[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of [...pinnedProjectIds, ...lockedTop]) {
    const entry = raw.trim().toLowerCase();
    if (entry.length === 0 || seen.has(entry)) continue;
    seen.add(entry);
    out.push(entry);
  }
  return out;
}

/**
 * Promote fast, demote slow: every running project is held until `now + cooldownMs`;
 * unexpired holds are kept (never longer than a fresh hold, so a lowered cooldown takes
 * effect); expired ones are dropped. `nextExpiryAt` is the earliest hold of a project
 * that is not running, so the caller can arm one timer to re-sort when it lapses.
 */
export function updateActiveHoldMap(
  prev: Readonly<Record<string, number>>,
  metrics: Record<string, ProjectMetrics>,
  now: number,
  cooldownMs: number,
): { next: Record<string, number>; nextExpiryAt: number | null } {
  const next: Record<string, number> = {};
  if (!(cooldownMs > 0)) return { next, nextExpiryAt: null };
  const ceiling = now + cooldownMs;
  for (const [id, until] of Object.entries(prev)) {
    if (typeof until === "number" && Number.isFinite(until) && until > now) next[id] = Math.min(until, ceiling);
  }
  for (const [id, m] of Object.entries(metrics)) if (m.runningCount > 0) next[id] = ceiling;
  let nextExpiryAt: number | null = null;
  for (const [id, until] of Object.entries(next)) {
    const running = Object.hasOwn(metrics, id) && metrics[id].runningCount > 0;
    if (!running && (nextExpiryAt === null || until < nextExpiryAt)) nextExpiryAt = until;
  }
  return { next, nextExpiryAt };
}

/** Visible project ids in sidebar order (first occurrence wins). */
export function projectIdsInOrder(sectionOrder: readonly string[]): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const entry of sectionOrder) {
    if (!entry.startsWith(PROJECT_PREFIX)) continue;
    const id = entry.slice(PROJECT_PREFIX.length);
    if (seen.has(id)) continue;
    seen.add(id);
    out.push(id);
  }
  return out;
}

/**
 * True iff the user moved projects relative to each other since Autosort last wrote
 * `lastWrittenProjectIds`. Only projects present in both lists count, so adding, hiding
 * or deleting a project, or moving non-project sections, is never a manual reorder.
 */
export function detectManualReorder(lastWrittenProjectIds: readonly string[], currentSectionOrder: readonly string[]): boolean {
  const { before, after } = survivingOrderPair(lastWrittenProjectIds, currentSectionOrder);
  if (before.length < 2) return false;
  return !ordersEqual(before, after);
}

/**
 * If the only relative change between `lastWrittenProjectIds` and `currentSectionOrder`
 * is a single surviving project moving to index 0 (the exact rewrite Cloudroom's built-in
 * `sidebar.autoLiftActiveProjects` performs when a user sends a message or starts a thread),
 * returns that lifted project id; otherwise returns `null`.
 */
export function singleLiftToTopId(lastWrittenProjectIds: readonly string[], currentSectionOrder: readonly string[]): string | null {
  const { before, after } = survivingOrderPair(lastWrittenProjectIds, currentSectionOrder);
  if (before.length < 2 || after[0] === before[0]) return null;
  const lifted = after[0];
  return ordersEqual(
    after.slice(1),
    before.filter((id) => id !== lifted),
  )
    ? lifted
    : null;
}

/**
 * True iff `projectId` has a visible, non-archived thread that could plausibly have triggered
 * Cloudroom's built-in `sidebar.autoLiftActiveProjects` — either currently active/pending, or
 * updated/created after `sinceMs` (the previous sort timestamp). An idle project with no new
 * activity is treated as a genuine manual drag to the top, not an auto-lift.
 */
export function isAutoLiftCandidate(projectId: string, threads: readonly ThreadSummary[], sinceMs: number): boolean {
  for (const thread of threads) {
    if (thread.projectId !== projectId) continue;
    if (thread.archivedAt != null || thread.visibility === "hidden") continue;
    if (isActiveStatus(thread.status, thread.hasPendingInteraction)) return true;
    if (sinceMs > 0) {
      const latest = Math.max(num(thread.lastActivityAt), num(thread.updatedAt), num(thread.createdAt));
      if (latest > sinceMs) return true;
    }
  }
  return false;
}

function survivingOrderPair(
  lastWrittenProjectIds: readonly string[],
  currentSectionOrder: readonly string[],
): { before: string[]; after: string[] } {
  const current = projectIdsInOrder(currentSectionOrder);
  const written = new Set(lastWrittenProjectIds);
  const survivingSet = new Set(current.filter((id) => written.has(id)));
  if (survivingSet.size < 2) return { before: [], after: [] };
  const before: string[] = [];
  const seen = new Set<string>();
  for (const id of lastWrittenProjectIds) {
    if (!survivingSet.has(id) || seen.has(id)) continue;
    seen.add(id);
    before.push(id);
  }
  const after = current.filter((id) => survivingSet.has(id));
  return { before, after };
}

export function computeProjectOrder(
  projects: readonly ProjectSummary[],
  threads: readonly ThreadSummary[],
  opts: {
    mode: SortMode;
    lockedTop: readonly string[];
    currentSectionOrder?: readonly string[];
    now?: number;
    /** Hold a recently running project in the running tier this long; 0 (default) disables. */
    demoteCooldownMs?: number;
    /** projectId → epoch ms until which it keeps its running-tier slot. */
    recentActiveUntil?: Readonly<Record<string, number>>;
  },
): ProjectOrderResult {
  const current = opts.currentSectionOrder ?? [];
  const now = opts.now ?? Date.now();
  const cooldownMs = opts.demoteCooldownMs ?? 0;
  const holds = opts.recentActiveUntil ?? {};
  const isEffectiveRunning = (id: string, m: ProjectMetrics): boolean =>
    m.runningCount > 0 || (cooldownMs > 0 && Object.hasOwn(holds, id) && num(holds[id]) > now);
  const visible: ProjectSummary[] = [];
  const seen = new Set<string>();
  for (const project of projects) {
    if (seen.has(project.id)) continue;
    seen.add(project.id);
    visible.push(project);
  }

  const metrics: Record<string, ProjectMetrics> = {};
  for (const project of visible) {
    const id = project.id.toLowerCase();
    const name = project.name.toLowerCase();
    metrics[project.id] = {
      runningCount: 0,
      latestActivityAt: 0,
      latestCreatedAt: 0,
      lockedIndex: opts.lockedTop.findIndex((entry) => entry === id || entry === name),
    };
  }

  for (const thread of threads) {
    if (thread.archivedAt != null || thread.visibility === "hidden") continue;
    const m = Object.hasOwn(metrics, thread.projectId) ? metrics[thread.projectId] : undefined;
    if (!m) continue;
    if (isActiveStatus(thread.status, thread.hasPendingInteraction)) m.runningCount += 1;
    const activity = num(thread.lastActivityAt ?? thread.updatedAt ?? thread.createdAt ?? 0);
    if (activity > m.latestActivityAt) m.latestActivityAt = activity;
    const created = num(thread.createdAt);
    if (created > m.latestCreatedAt) m.latestCreatedAt = created;
  }

  const sidebarIndex = new Map<string, number>();
  current.forEach((entry, index) => {
    if (entry.startsWith(PROJECT_PREFIX) && !sidebarIndex.has(entry)) sidebarIndex.set(entry, index);
  });
  const existingIndex = (id: string) => sidebarIndex.get(PROJECT_PREFIX + id) ?? Number.MAX_SAFE_INTEGER;

  const sorted = [...visible].sort((pa, pb) => {
    const a = metrics[pa.id];
    const b = metrics[pb.id];
    const aLocked = a.lockedIndex >= 0;
    const bLocked = b.lockedIndex >= 0;
    if (aLocked !== bLocked) return aLocked ? -1 : 1;
    if (aLocked && bLocked && a.lockedIndex !== b.lockedIndex) return a.lockedIndex - b.lockedIndex;

    if (opts.mode === "running-first") {
      const aRunning = isEffectiveRunning(pa.id, a);
      const bRunning = isEffectiveRunning(pb.id, b);
      if (aRunning !== bRunning) return aRunning ? -1 : 1;
    }
    if (opts.mode === "last-created") {
      if (a.latestCreatedAt !== b.latestCreatedAt) return b.latestCreatedAt - a.latestCreatedAt;
      if (a.latestActivityAt !== b.latestActivityAt) return b.latestActivityAt - a.latestActivityAt;
    } else {
      if (a.latestActivityAt !== b.latestActivityAt) return b.latestActivityAt - a.latestActivityAt;
      if (a.latestCreatedAt !== b.latestCreatedAt) return b.latestCreatedAt - a.latestCreatedAt;
    }
    const byIndex = existingIndex(pa.id) - existingIndex(pb.id);
    if (byIndex !== 0) return byIndex;
    const byName = pa.name.localeCompare(pb.name);
    if (byName !== 0) return byName;
    return pa.id < pb.id ? -1 : pa.id > pb.id ? 1 : 0;
  });

  const orderedProjectIds = sorted.map((p) => p.id);
  return { orderedProjectIds, nextSectionOrder: buildSectionOrder(current, orderedProjectIds, seen), metrics };
}

/**
 * Fill the existing visible `project:*` slots with the new order, keep every
 * non-project section where it is, drop stale/duplicate project entries, and
 * append projects that had no slot right after the last project slot.
 */
function buildSectionOrder(current: readonly string[], orderedIds: readonly string[], visibleIds: ReadonlySet<string>): string[] {
  const queue = orderedIds.map((id) => PROJECT_PREFIX + id);
  const out: string[] = [];
  const emitted = new Set<string>();
  const usedSlots = new Set<string>();
  let lastProjectSlot = -1;

  for (const entry of current) {
    if (entry.startsWith(PROJECT_PREFIX)) {
      const id = entry.slice(PROJECT_PREFIX.length);
      if (!visibleIds.has(id) || usedSlots.has(entry)) continue; // stale or duplicate slot
      usedSlots.add(entry);
      const next = queue.shift();
      if (next === undefined) continue;
      out.push(next);
      emitted.add(next);
      lastProjectSlot = out.length - 1;
    } else if (!emitted.has(entry)) {
      out.push(entry);
      emitted.add(entry);
    }
  }

  if (queue.length > 0) {
    let insertAt: number;
    if (lastProjectSlot >= 0) insertAt = lastProjectSlot + 1;
    else if (out.length === 0) {
      out.push("pinned");
      insertAt = 1;
    } else {
      const pinned = out.indexOf("pinned");
      const threads = out.indexOf("threads");
      insertAt = pinned >= 0 ? pinned + 1 : threads >= 0 ? threads : 0;
    }
    out.splice(insertAt, 0, ...queue);
  }
  return out;
}
