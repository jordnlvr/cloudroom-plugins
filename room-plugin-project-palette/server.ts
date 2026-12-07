// room-plugin-project-palette backend entry — KV-backed project → color map exposed over RPC, CLI, and realtime.
import { defineRpcContract, type RoomPluginApi } from "@cloudroom-dev/plugin-sdk";
import { z } from "zod";
import {
  PALETTE,
  PROJECT_COLOR_IDS,
  HEX_COLOR_PATTERN,
  PROJECT_ID_PATTERN,
  getSwatch,
  isValidProjectId,
  normalizeColorValue,
  pickUnusedColorId,
  sanitizeAssignments,
  type ProjectColorValue,
} from "./lib/palette.ts";

const STORAGE_KEY = "project-palette";
const CHANGED_TOPIC = "colors-changed";

const colorIdSchema = z.enum(PROJECT_COLOR_IDS);
const hexColorSchema = z
  .string()
  .length(7)
  .regex(HEX_COLOR_PATTERN)
  .transform((hex) => hex.toLowerCase() as `#${string}`);
/** A palette id or a custom `#rrggbb` color (stored lowercase). */
const colorValueSchema = z.union([colorIdSchema, hexColorSchema]);
const projectIdSchema = z.string().max(128).regex(PROJECT_ID_PATTERN);
const colorsSchema = z.record(z.string(), colorValueSchema);

export const rpcContract = defineRpcContract({
  colors_list: { input: z.null(), output: z.object({ colors: colorsSchema }) },
  colors_set: {
    input: z.strictObject({ projectId: projectIdSchema, colorId: colorValueSchema }),
    output: z.object({ colors: colorsSchema, assigned: colorValueSchema }),
  },
  colors_assign_unused: {
    input: z.strictObject({ projectId: projectIdSchema }),
    output: z.object({ colors: colorsSchema, assigned: colorIdSchema }),
  },
  colors_clear: { input: z.strictObject({ projectId: projectIdSchema }), output: z.object({ colors: colorsSchema }) },
  colors_clear_all: { input: z.null(), output: z.object({ colors: colorsSchema }) },
});

type ColorMap = Record<string, ProjectColorValue>;

export default async function plugin(room: RoomPluginApi) {
  room.log.info("loaded");

  // Read by the app overlay through useSettings(); configure via `room-cli plugin config project-palette`.
  room.settings.define({
    showColorDot: { type: "boolean", label: "Show color dot left of project title", default: true },
    colorProjectTitle: { type: "boolean", label: "Tint project title", default: true },
    colorThreadIcons: { type: "boolean", label: "Tint thread computer icons", default: true },
    defaultMode: {
      type: "select",
      label: "Default for uncolored projects",
      options: ["neutral", "auto-unused"],
      experimental_optionLabels: {
        neutral: "Neutral / White (no tint)",
        "auto-unused": "Auto-assign an unused color",
      },
      default: "neutral",
    },
    projectSeparator: {
      type: "select",
      label: "Project separation",
      options: ["spacing", "hairline", "none"],
      experimental_optionLabels: {
        spacing: "Subtle spacing",
        hairline: "Spacing + faint divider line",
        none: "Cloudroom default",
      },
      default: "spacing",
    },
    showThreadHeaderDot: { type: "boolean", label: "Show project color dot in thread header", default: true },
  });

  const load = async (): Promise<ColorMap> => sanitizeAssignments(await room.storage.kv.get<unknown>(STORAGE_KEY));

  // Serialize read-modify-write mutations so concurrent RPC/CLI calls cannot drop each other's writes.
  let queue: Promise<unknown> = Promise.resolve();
  const mutate = <T>(fn: (colors: ColorMap) => { next: ColorMap; result: T }): Promise<{ colors: ColorMap; result: T }> => {
    const run = queue.then(async () => {
      const { next, result } = fn(await load());
      await room.storage.kv.set(STORAGE_KEY, next);
      room.realtime.publish(CHANGED_TOPIC, { ts: Date.now() });
      return { colors: next, result };
    });
    queue = run.catch(() => undefined);
    return run;
  };

  const setColor = (projectId: string, colorId: ProjectColorValue) =>
    mutate((colors) => ({ next: { ...colors, [projectId]: colorId }, result: colorId }));
  const assignUnused = (projectId: string) =>
    mutate((colors) => {
      const assigned = pickUnusedColorId(colors, projectId);
      return { next: { ...colors, [projectId]: assigned }, result: assigned };
    });
  const clear = (projectId: string) =>
    mutate((colors) => {
      const next = { ...colors };
      delete next[projectId];
      return { next, result: null };
    });
  const clearAll = () => mutate(() => ({ next: {}, result: null }));

  room.rpc.register(rpcContract, {
    colors_list: async () => ({ colors: await load() }),
    colors_set: async ({ projectId, colorId }) => {
      const { colors, result } = await setColor(projectId, colorId);
      return { colors, assigned: result };
    },
    colors_assign_unused: async ({ projectId }) => {
      const { colors, result } = await assignUnused(projectId);
      return { colors, assigned: result };
    },
    colors_clear: async ({ projectId }) => ({ colors: (await clear(projectId)).colors }),
    colors_clear_all: async () => ({ colors: (await clearAll()).colors }),
  });

  const usage = {
    list: "room-cli project-palette list [--json]",
    set: "room-cli project-palette set <projectId> <colorId|#rrggbb> [--json]",
    auto: "room-cli project-palette auto <projectId> [--json]",
    clear: "room-cli project-palette clear <projectId> [--json]",
    palette: "room-cli project-palette palette [--json]",
  };
  const help = ["Usage:", ...Object.values(usage).map((u) => `  ${u}`)].join("\n");
  const badProjectId = "Invalid project id: use letters, digits, '-' or '_' (max 128). Find ids with `room-cli project list`.";
  const badColorId = "Invalid color: use a palette id (see `room-cli project-palette palette`) or a 6-digit hex color like #3b82f6.";
  const colorLabel = (value: ProjectColorValue) => `${value} (${getSwatch(value)?.name ?? "custom"})`;
  const formatMap = (colors: ColorMap) => {
    const ids = Object.keys(colors).sort();
    return ids.length ? ids.map((id) => `${id}  ${colorLabel(colors[id])}`).join("\n") : "No project colors set.";
  };

  room.cli.register({
    name: "project-palette",
    summary: "Assign sidebar colors to Cloudroom projects",
    commands: [
      { name: "list", summary: "List project color assignments", usage: usage.list },
      { name: "set", summary: "Set a project's color", usage: usage.set },
      { name: "auto", summary: "Give a project an unused palette color", usage: usage.auto },
      { name: "clear", summary: "Reset a project to the default (neutral)", usage: usage.clear },
      { name: "palette", summary: `List the ${PALETTE.length} palette colors`, usage: usage.palette },
    ],
    async run(argv) {
      const asJson = argv.includes("--json");
      const [sub, ...rest] = argv.filter((a) => a !== "--json");
      const ok = (val: unknown, text: string) => ({ exitCode: 0, stdout: asJson ? JSON.stringify(val) : text });
      const fail = (message: string) => ({ exitCode: 1, stderr: message });

      if (!sub || sub === "help" || sub === "--help") return { exitCode: 0, stdout: help };
      if (sub === "list" && rest.length === 0) {
        const colors = await load();
        return ok({ colors }, formatMap(colors));
      }
      if (sub === "palette" && rest.length === 0) {
        return ok(
          { palette: PALETTE },
          PALETTE.map((s) => `${s.id.padEnd(9)} ${s.name.padEnd(12)} light ${s.lightDot}  dark ${s.darkDot}`).join("\n"),
        );
      }
      if (sub === "set" && rest.length === 2) {
        const [projectId, rawColor] = rest;
        if (!isValidProjectId(projectId)) return fail(badProjectId);
        const colorId = normalizeColorValue(rawColor);
        if (!colorId) return fail(badColorId);
        const { colors, result } = await setColor(projectId, colorId);
        return ok({ colors, assigned: result }, `${projectId} → ${colorLabel(result)}`);
      }
      if (sub === "auto" && rest.length === 1) {
        const [projectId] = rest;
        if (!isValidProjectId(projectId)) return fail(badProjectId);
        const { colors, result } = await assignUnused(projectId);
        return ok({ colors, assigned: result }, `${projectId} → ${colorLabel(result)}`);
      }
      if (sub === "clear" && rest.length === 1) {
        const [projectId] = rest;
        if (!isValidProjectId(projectId)) return fail(badProjectId);
        const { colors } = await clear(projectId);
        return ok({ colors }, `${projectId} → default (neutral)`);
      }
      return fail(help);
    },
  });

  room.onDispose(() => {
    room.log.info("disposed");
  });
}
