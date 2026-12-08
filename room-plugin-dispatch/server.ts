import { defineRpcContract, type RoomPluginApi } from "@cloudroom-dev/plugin-sdk";
import { z } from "zod";
import { registerCli } from "./lib/cli.ts";
import { humanizeError, summarizeAssistantText } from "./lib/format.ts";
import {
  ackInput, changedTopic, dispatchSlip, dispatchState, muteInput, placement,
  referenceId, sendInput, snoozeInput, timestamp, toolInput, watchInput,
} from "./lib/schemas.ts";
import { createDispatchStore } from "./lib/store.ts";

const sendOutput = z.strictObject({ ok: z.literal(true), slip: dispatchSlip });
const ackOutput = z.strictObject({ ok: z.literal(true), cleared: z.number().int().nonnegative() });
const watchOutput = z.strictObject({ ok: z.literal(true), watched: z.boolean(), watchedThreads: z.array(referenceId) });
const muteOutput = z.strictObject({ ok: z.literal(true), mutedUntil: timestamp.nullable() });

export const rpcContract = defineRpcContract({
  dispatch_state: { input: z.null(), output: dispatchState },
  dispatch_send: { input: sendInput, output: sendOutput },
  dispatch_ack: { input: ackInput, output: ackOutput },
  dispatch_snooze: { input: snoozeInput, output: z.strictObject({ ok: z.boolean(), snoozedUntil: timestamp.nullable() }) },
  dispatch_watch: { input: watchInput, output: watchOutput },
  dispatch_mute: { input: muteInput, output: muteOutput },
});

type SendInput = z.infer<typeof sendInput>;
type Thread = Awaited<ReturnType<RoomPluginApi["sdk"]["threads"]["get"]>>;

export function registerDispatch(room: RoomPluginApi, { clock = Date.now, wakeIntervalMs = 30_000 } = {}) {
  const settings = room.settings.define({
    placement: { type: "select", options: [...placement.options], default: "bottom-right", label: "Overlay placement" },
    notifyOnInput: { type: "boolean", default: true, label: "Alert when a thread needs input" },
    notifyOnError: { type: "boolean", default: true, label: "Alert when a thread fails" },
    notifyOnWatchedDone: { type: "boolean", default: true, label: "Alert when a watched thread finishes" },
    notifyOnLoopThreads: { type: "boolean", default: true, label: "Alert when a loop thread finishes" },
    sound: { type: "select", options: ["off", "soft"], default: "off", label: "Alert chime" },
  });

  const store = createDispatchStore(room.storage.kv, clock);
  const lifetime = new AbortController();

  function publish() {
    if (lifetime.signal.aborted) return;
    try {
      room.realtime.publish(changedTopic, { now: clock() });
    } catch {
      room.log.warn("Could not refresh Dispatch clients.");
    }
  }

  async function bestEffort<T>(lookup: (signal: AbortSignal) => Promise<T>, signal = lifetime.signal) {
    try {
      return await lookup(AbortSignal.any([signal, AbortSignal.timeout(1500)]));
    } catch {
      return null;
    }
  }

  async function metadata(thread: Thread | null, threadId?: string, projectId?: string, signal?: AbortSignal) {
    const resolvedProjectId = projectId ?? thread?.projectId;
    const validProjectId = referenceId.safeParse(resolvedProjectId);
    const project = validProjectId.success
      ? await bestEffort((lookupSignal) => room.sdk.projects.get({ projectId: validProjectId.data, signal: lookupSignal }), signal) : null;
    return {
      threadId: threadId ?? thread?.id ?? null,
      threadTitle: thread?.title ?? thread?.titleFallback ?? null,
      projectId: validProjectId.data ?? null,
      projectName: project?.name ?? null,
    };
  }

  async function send(input: SendInput, source = "Dispatch", signal = lifetime.signal) {
    const threadId = input.threadId;
    const activeSignal = AbortSignal.any([lifetime.signal, signal]);
    activeSignal.throwIfAborted();
    const thread = threadId ? await bestEffort((lookupSignal) => room.sdk.threads.get({ threadId, signal: lookupSignal }), activeSignal) : null;
    const context = await metadata(thread, threadId, input.projectId, activeSignal);
    activeSignal.throwIfAborted();
    const slip = await store.send({ ...input, ...context, kind: input.kind ?? "info", source: input.source ?? source });
    if (!slip) throw new Error("Could not send dispatch slip.");
    publish();
    return { ok: true as const, slip };
  }

  async function acknowledge(input: z.infer<typeof ackInput>) {
    const cleared = await store.acknowledge(input);
    if (cleared) publish();
    return { ok: true as const, cleared };
  }

  async function watch({ threadId, watch: enabled }: z.infer<typeof watchInput>) {
    const { watched, watchedThreads, changed } = await store.watch(threadId, enabled);
    if (changed) publish();
    return { ok: true as const, watched, watchedThreads };
  }

  async function mute({ minutes }: z.infer<typeof muteInput>) {
    const mutedUntil = await store.mute(minutes);
    publish();
    return { ok: true as const, mutedUntil };
  }

  room.rpc.register(rpcContract, {
    dispatch_state: () => store.state(),
    dispatch_send: (input) => send(input),
    dispatch_ack: acknowledge,
    dispatch_snooze: async ({ id, minutes }) => {
      const snoozedUntil = await store.snooze(id, minutes);
      if (snoozedUntil !== null) publish();
      return { ok: snoozedUntil !== null, snoozedUntil };
    },
    dispatch_watch: watch,
    dispatch_mute: mute,
  });

  // Preserve lifecycle order across asynchronous lookups for the same thread.
  const events = new Map<string, Promise<void>>();
  function forThread(thread: Thread, run: () => Promise<void>) {
    const task = (events.get(thread.id) ?? Promise.resolve()).then(async () => {
      if (!lifetime.signal.aborted) await run();
    }).catch(() => {
      if (!lifetime.signal.aborted) room.log.warn("Could not process a Dispatch thread event.");
    }).finally(() => {
      if (events.get(thread.id) === task) events.delete(thread.id);
    });
    events.set(thread.id, task);
    return task;
  }

  function canNotify(thread: Thread) {
    return thread.archivedAt === null && thread.deletedAt === null;
  }

  room.events.on("interaction.pending", ({ thread, interaction }) => forThread(thread, async () => {
    if (!canNotify(thread) || !(await settings.get()).notifyOnInput) return;
    const context = await metadata(thread);
    if (lifetime.signal.aborted) return;
    const body = interaction.payload.kind === "plugin" ? interaction.payload.title
      : interaction.payload.kind === "user_question" ? (interaction.payload.questions[0]?.prompt ?? "") : "";
    if (await store.send({
      ...context, kind: "input", source: "Needs input", title: "A thread needs your input",
      body: body || "Open the thread to respond.", dedupeKey: `interaction:${thread.id}:${interaction.id ?? "pending"}`,
    }, true)) publish();
  }));

  room.events.on("thread.failed", ({ thread, error, errorInfo, notify }) => forThread(thread, async () => {
    if (notify === false || !canNotify(thread) || !(await settings.get()).notifyOnError) return;
    const context = await metadata(thread);
    if (lifetime.signal.aborted) return;
    if (await store.send({
      ...context, kind: "error", source: "Thread failed", title: "A thread failed",
      body: humanizeError(error, errorInfo?.category), dedupeKey: `error:${thread.id}`,
    }, true)) publish();
  }));

  room.events.on("thread.idle", ({ thread, lastAssistantText, notify }) => forThread(thread, async () => {
    if (notify === false || !canNotify(thread)) return;
    const prefs = await settings.get();
    // These are the Cloud loop fallbacks used by the Loops plugin in Cloudroom v193.
    const cloudLoop = thread.executionTarget === "cloud" &&
      (thread.titleFallback === "Automation run" || thread.titleFallback === "Loop run");
    const pluginLoop = thread.originPluginId === "automations";
    const possibleLoop = prefs.notifyOnLoopThreads && (cloudLoop || pluginLoop);
    if (!prefs.notifyOnWatchedDone && !possibleLoop) return;
    const state = await store.state();
    if (state.mutedUntil !== null) return;
    const watched = prefs.notifyOnWatchedDone && state.watchedThreads.includes(thread.id);
    const loopMetadata = possibleLoop && pluginLoop && !cloudLoop
      ? await bestEffort((signal) => room.sdk.threads.getPluginMetadata({ threadId: thread.id, pluginId: "automations", signal })) : null;
    const loop = possibleLoop && !loopMetadata?.workflowScan;
    if (!watched && !loop) return;
    const context = await metadata(thread);
    if (lifetime.signal.aborted) return;
    if (await store.finishThread(thread.id, {
      ...context, kind: "done", source: "Watched thread", title: "A thread finished",
      body: summarizeAssistantText(lastAssistantText), dedupeKey: `done:${thread.id}`,
    }, prefs.notifyOnWatchedDone, loop)) publish();
  }));

  room.events.on("thread.active", ({ thread }) => forThread(thread, async () => {
    if (await store.clearThreadActive(thread.id)) publish();
  }));

  const cleanup = ({ thread }: { thread: Thread }) => forThread(thread, async () => {
    if (await store.cleanupThread(thread.id)) publish();
  });
  room.events.on("thread.archived", cleanup);
  room.events.on("thread.deleted", cleanup);

  registerCli(room, { send: (input) => send(input, "CLI"), state: store.state, acknowledge, watch, mute });

  room.agents.registerTool({
    name: "dispatch_notify",
    description: "Send a short Dispatch slip when a result, failure, or decision needs the user's attention.",
    presentation: { label: { pending: "Sending dispatch slip", completed: "Sent dispatch slip" } },
    parameters: toolInput,
    async execute(input, ctx) {
      const { slip } = await send(sendInput.parse({
        ...input, threadId: input.threadId ?? ctx.threadId, projectId: ctx.projectId,
      }), "Agent", ctx.signal);
      return `Sent dispatch slip ${slip.serial}.`;
    },
  });

  let lastWakeCheck = clock();
  let checking = false;
  const timer = setInterval(async () => {
    if (checking) return;
    checking = true;
    try {
      const { changed, now } = await store.expiredSince(lastWakeCheck);
      lastWakeCheck = now;
      if (changed) publish();
    } catch {
      if (!lifetime.signal.aborted) room.log.warn("Could not check Dispatch snoozes.");
    } finally {
      checking = false;
    }
  }, wakeIntervalMs);
  timer.unref();
  room.onDispose(() => {
    lifetime.abort();
    clearInterval(timer);
  });
}

export default function plugin(room: RoomPluginApi) {
  return registerDispatch(room);
}
