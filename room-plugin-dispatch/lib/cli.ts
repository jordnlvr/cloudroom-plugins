import { cliCommand, defineCli, PluginCliError, type RoomPluginApi } from "@cloudroom-dev/plugin-sdk";
import { z } from "zod";
import { parseDurationMs } from "./format.ts";
import {
  ackInput, muteInput, sendInput, slipKind, watchInput, type DispatchSlip, type DispatchState,
} from "./schemas.ts";

interface Actions {
  send(input: z.infer<typeof sendInput>): Promise<{ ok: true; slip: DispatchSlip }>;
  state(): Promise<DispatchState>;
  acknowledge(input: z.infer<typeof ackInput>): Promise<{ ok: true; cleared: number }>;
  watch(input: z.infer<typeof watchInput>): Promise<{ ok: true; watched: boolean; watchedThreads: string[] }>;
  mute(input: z.infer<typeof muteInput>): Promise<{ ok: true; mutedUntil: number | null }>;
}

const json = { type: "boolean", description: "Print JSON" } as const;
const all = { type: "boolean", description: "Select all slips" } as const;
const off = { type: "boolean", description: "Turn off" } as const;

function validate<T>(schema: z.ZodType<T>, input: unknown, message: string) {
  const result = schema.safeParse(input);
  if (!result.success) throw new PluginCliError(message, { code: "invalid_input" });
  return result.data;
}

function reply(asJson: boolean, result: unknown, message: string) {
  return { exitCode: 0, stdout: asJson ? JSON.stringify(result) : message };
}

function formatSlip(slip: DispatchSlip) {
  return `${slip.serial}  ${slip.kind.toUpperCase()}  ${slip.title}${slip.body ? ` — ${slip.body}` : ""}`;
}

function publicSlip({ serial, kind, title, body, source, threadTitle, projectName, createdAt, snoozedUntil, acknowledgedAt, sticky }: DispatchSlip) {
  return { serial, kind, title, body, source, threadTitle, projectName, createdAt, snoozedUntil, acknowledgedAt, sticky };
}

export function registerCli(room: RoomPluginApi, actions: Actions) {
  room.cli.register(defineCli({
    name: "dispatch",
    summary: "Send, list, clear, and manage attention slips",
    commands: {
      send: cliCommand({
        summary: "Send a slip even when automatic alerts are muted",
        options: {
          title: { type: "string", required: true, description: "Slip title (up to 120 characters)" },
          body: { type: "string", description: "Slip body (up to 400 characters)" },
          kind: { type: "enum", values: slipKind.options, description: "Slip kind (default info)" },
          source: { type: "string", description: "Source label (up to 48 characters)" },
          thread: { type: "string", description: "Associated thread (defaults to the current thread)" },
          project: { type: "string", description: "Associated project (defaults to the current project)" },
          dedupe: { type: "string", description: "Update an unacknowledged slip with the same key" },
          json,
        },
        async run({ options }, ctx) {
          const input = validate(sendInput, {
            title: options.title, body: options.body, kind: options.kind, source: options.source,
            threadId: options.thread ?? ctx.threadId, projectId: options.project ?? ctx.projectId,
            dedupeKey: options.dedupe,
          }, "Invalid slip fields. See dispatch send --help for limits.");
          const { slip } = await actions.send(input);
          return reply(options.json, { ok: true, slip: publicSlip(slip) }, `Sent ${formatSlip(slip)}`);
        },
      }),
      list: cliCommand({
        summary: "List active slips",
        options: { all: { ...all, description: "Include recent acknowledged history" }, json },
        async run({ options }) {
          const { active, snoozedCount, history } = await actions.state();
          const lines = active.map(formatSlip);
          if (snoozedCount) lines.push(`Snoozed: ${snoozedCount}`);
          if (options.all && history.length) lines.push("Recent history", ...history.map(formatSlip));
          const result = { active: active.map(publicSlip), snoozedCount,
            ...(options.all ? { history: history.map(publicSlip) } : {}) };
          return reply(options.json, result, lines.join("\n") || "No dispatch slips.");
        },
      }),
      clear: cliCommand({
        summary: "Acknowledge one slip or all pending slips",
        positionals: [{ name: "id", description: "Desk serial such as D-001" }],
        options: { all, json },
        async run({ options, positionals }) {
          const input = validate(ackInput, { id: positionals.id, all: options.all }, "Specify a slip serial or --all.");
          const result = await actions.acknowledge(input);
          return reply(options.json, result, `Cleared ${result.cleared} dispatch slip(s).`);
        },
      }),
      watch: cliCommand({
        summary: "Watch a thread until its next completion",
        positionals: [{ name: "threadId", description: "Thread ID (defaults to the current thread)" }],
        options: { off, json },
        async run({ options, positionals }, ctx) {
          const input = validate(watchInput, { threadId: positionals.threadId ?? ctx.threadId, watch: !options.off },
            "Supply a valid thread ID or run this from a thread.");
          const { watched, watchedThreads } = await actions.watch(input);
          return reply(options.json, { ok: true, watched, watchedCount: watchedThreads.length },
            watched ? "Watching for the thread’s next completion." : "Thread watch removed.");
        },
      }),
      mute: cliCommand({
        summary: "Pause automatic alerts for a duration",
        positionals: [{ name: "duration", description: "Duration from 1m to 24h, such as 30m or 2h" }],
        options: { off, json },
        async run({ options, positionals }) {
          const duration = positionals.duration;
          const ms = options.off && duration === undefined ? 0 : !options.off && duration ? parseDurationMs(duration) : null;
          const input = validate(muteInput, { minutes: ms === null ? null : ms / 60_000 },
            "Supply a duration from 1m to 24h or use --off.");
          const result = await actions.mute(input);
          return reply(options.json, result, result.mutedUntil === null ? "Automatic alerts are on."
            : `Automatic alerts muted for ${input.minutes} minute(s).`);
        },
      }),
    },
  }));
}
