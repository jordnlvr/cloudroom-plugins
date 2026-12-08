import { randomBytes } from "node:crypto";
import { z } from "zod";
import { redactIds } from "./format.ts";
import { dispatchSlip, referenceId, timestamp, type DispatchSlip, type SlipKind } from "./schemas.ts";

export const stateKey = "dispatch:state:v1";
const capacity = 100;
const urgency: Record<SlipKind, number> = { input: 0, error: 0, done: 1, info: 2 };
const storedState = z.strictObject({
  nextSerial: z.number().int().positive(),
  slips: z.array(dispatchSlip).max(capacity),
  watchedThreads: z.array(referenceId).max(capacity),
  mutedUntil: timestamp.nullable(),
});
type StoredState = z.infer<typeof storedState>;
type NewSlip = Pick<DispatchSlip, "title" | "kind" | "source"> & Partial<Pick<DispatchSlip,
  "body" | "threadId" | "threadTitle" | "projectId" | "projectName" | "dedupeKey" | "sticky">>;

interface KvAdapter {
  get(key: string): Promise<unknown>;
  set(key: string, value: StoredState): Promise<void>;
}

export function createDispatchStore(kv: KvAdapter, clock = Date.now) {
  let queue: Promise<unknown> = Promise.resolve();

  async function read(): Promise<StoredState> {
    const data = await kv.get(stateKey);
    return data === undefined ? { nextSerial: 1, slips: [], watchedThreads: [], mutedUntil: null }
      : storedState.parse(data);
  }

  function transact<T>(change: (state: StoredState, now: number) => { value: T; changed: boolean }): Promise<T> {
    const task = queue.then(async () => {
      const state = await read();
      const { value, changed } = change(state, clock());
      if (changed) {
        // Cloudroom also caps a single KV value at 256 KB.
        while (state.slips.length > capacity || Buffer.byteLength(JSON.stringify(state)) > 256_000) {
          evictOldest(state.slips);
        }
        await kv.set(stateKey, state);
      }
      return value;
    });
    queue = task.catch(() => undefined);
    return task;
  }

  return {
    async expiredSince(since: number) {
      await queue;
      const state = await read();
      const now = clock();
      const expired = (at: number | null) => at !== null && at > since && at <= now;
      return { now, changed: expired(state.mutedUntil) || state.slips.some((slip) =>
        slip.acknowledgedAt === null && expired(slip.snoozedUntil)) };
    },
    async state() {
      await queue;
      const state = await read();
      const now = clock();
      const pending = state.slips.filter((slip) => slip.acknowledgedAt === null).reverse();
      const active = pending.filter((slip) => slip.snoozedUntil === null || slip.snoozedUntil <= now);
      active.sort((a, b) => urgency[a.kind] - urgency[b.kind] || b.createdAt - a.createdAt);
      const history = state.slips.filter((slip) => slip.acknowledgedAt !== null).reverse()
        .sort((a, b) => (b.acknowledgedAt ?? 0) - (a.acknowledgedAt ?? 0)).slice(0, 20);
      return { active, snoozedCount: pending.length - active.length, history, watchedThreads: state.watchedThreads,
        mutedUntil: isMuted(state, now) ? state.mutedUntil : null, now };
    },
    send(input: NewSlip, automatic = false) {
      return transact<DispatchSlip | null>((state, now) => {
        if (automatic && isMuted(state, now)) return { value: null, changed: false };
        return { value: upsert(state, input, now), changed: true };
      });
    },
    finishThread(threadId: string, input: NewSlip, watchedEnabled: boolean, loopEnabled: boolean) {
      return transact<DispatchSlip | null>((state, now) => {
        if (isMuted(state, now)) return { value: null, changed: false };
        const watched = watchedEnabled && state.watchedThreads.includes(threadId);
        if (!watched && !loopEnabled) return { value: null, changed: false };
        if (watched) state.watchedThreads = state.watchedThreads.filter((id) => id !== threadId);
        const source = watched ? "Watched thread" : "Loop finished";
        return { value: upsert(state, { ...input, source }, now), changed: true };
      });
    },
    acknowledge(selection: { id?: string; all?: boolean }) {
      return transact((state, now) => {
        const value = acknowledge(state, now, (slip) => selection.all === true ||
          slip.id === selection.id || slip.serial === selection.id);
        return { value, changed: value > 0 };
      });
    },
    snooze(id: string, minutes: number) {
      return transact((state, now) => {
        const slip = state.slips.find((item) => item.acknowledgedAt === null && item.id === id);
        if (!slip) return { value: null, changed: false };
        slip.snoozedUntil = now + minutes * 60_000;
        return { value: slip.snoozedUntil, changed: true };
      });
    },
    watch(threadId: string, enabled: boolean) {
      return transact((state) => {
        const changed = state.watchedThreads.includes(threadId) !== enabled;
        if (changed) {
          state.watchedThreads = enabled ? [...state.watchedThreads, threadId].slice(-capacity)
            : state.watchedThreads.filter((id) => id !== threadId);
        }
        return { value: { watched: enabled, watchedThreads: state.watchedThreads, changed }, changed };
      });
    },
    mute(minutes: number) {
      return transact((state, now) => {
        state.mutedUntil = minutes ? now + minutes * 60_000 : null;
        return { value: state.mutedUntil, changed: true };
      });
    },
    cleanupThread(threadId: string) {
      return transact((state, now) => {
        const wasWatched = state.watchedThreads.includes(threadId);
        if (wasWatched) state.watchedThreads = state.watchedThreads.filter((id) => id !== threadId);
        const cleared = acknowledge(state, now, (slip) => slip.threadId === threadId);
        const changed = wasWatched || cleared > 0;
        return { value: changed, changed };
      });
    },
    clearThreadActive(threadId: string) {
      return transact((state, now) => {
        const cleared = acknowledge(state, now, (slip) =>
          slip.threadId === threadId &&
          slip.dedupeKey !== null &&
          (slip.dedupeKey.startsWith(`interaction:${threadId}:`) || slip.dedupeKey === `error:${threadId}`));
        return { value: cleared > 0, changed: cleared > 0 };
      });
    },
  };
}

function isMuted(state: StoredState, now: number) {
  return state.mutedUntil !== null && state.mutedUntil > now;
}

function acknowledge(state: StoredState, now: number, matches: (slip: DispatchSlip) => boolean) {
  let cleared = 0;
  for (const slip of state.slips) {
    if (slip.acknowledgedAt !== null || !matches(slip)) continue;
    slip.acknowledgedAt = now;
    slip.snoozedUntil = null;
    cleared++;
  }
  return cleared;
}

function upsert(state: StoredState, input: NewSlip, now: number): DispatchSlip {
  const title = redactIds(input.title).slice(0, 120).trimEnd() || "Dispatch notice";
  const body = redactIds(input.body ?? "").slice(0, 400).trimEnd();
  const dedupeKey = input.dedupeKey ?? null;
  const existing = dedupeKey === null ? undefined : state.slips.find((slip) =>
    slip.dedupeKey === dedupeKey && slip.acknowledgedAt === null);
  const source = redactIds(input.source).slice(0, 48).trimEnd() || "Dispatch";
  const threadId = input.threadId ?? null;
  const threadTitle = redactIds(input.threadTitle ?? "").slice(0, 120).trimEnd() || null;
  const projectId = input.projectId ?? null;
  const projectName = redactIds(input.projectName ?? "").slice(0, 120).trimEnd() || null;
  const sticky = input.sticky ?? true;
  if (existing) {
    return Object.assign(existing, {
      kind: input.kind, title, body, source, threadId, threadTitle, projectId, projectName,
      createdAt: now, snoozedUntil: null, sticky,
    });
  }

  const slip = dispatchSlip.parse({
    id: `dsp_${now.toString(36)}_${randomBytes(8).toString("hex")}`,
    serial: `D-${String(state.nextSerial++).padStart(3, "0")}`,
    kind: input.kind, title, body, source, threadId, threadTitle, projectId, projectName,
    dedupeKey, createdAt: now, snoozedUntil: null, acknowledgedAt: null, sticky,
  });
  state.slips.push(slip);
  return slip;
}

function evictOldest(slips: DispatchSlip[]) {
  // Prefer the oldest acknowledgment. If every slip is pending, evict the least recent.
  let oldest = 0;
  let oldestAck = -1;
  let oldestAcknowledgedAt = Infinity;
  for (const [index, slip] of slips.entries()) {
    if (slip.createdAt < slips[oldest].createdAt) oldest = index;
    if (slip.acknowledgedAt !== null && slip.acknowledgedAt < oldestAcknowledgedAt) {
      oldestAck = index;
      oldestAcknowledgedAt = slip.acknowledgedAt;
    }
  }
  slips.splice(oldestAck < 0 ? oldest : oldestAck, 1);
}
