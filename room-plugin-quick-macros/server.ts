import { defineRpcContract, type RoomPluginApi } from "@cloudroom-dev/plugin-sdk";
import { z } from "zod";
import {
  normalizeDescriptionInput,
  normalizeKeywordInput,
  normalizePrefix,
  normalizeSnippets,
  planStarterPackInstall,
  type DefaultAction,
  type InsertMode,
  type MacroDescriptionMap,
  type MacroUsageMap,
} from "./lib/macros.ts";

const macroToneSchema = z.enum(["closeout", "ship", "design", "audit", "plain", "auto", "custom"]);
const triggerPrefixSchema = z.enum(["!", ";", "::"]);
const defaultActionSchema = z.enum(["insert", "send"]);
const insertModeSchema = z.enum(["expand", "keyword"]);

const macroSchema = z.object({
  id: z.string(),
  name: z.string(),
  keyword: z.string(),
  text: z.string(),
  pinned: z.boolean(),
  scope: z.enum(["personal", "team"]),
  tags: z.array(z.string()),
  summary: z.string(),
  description: z.string(),
  definition: z.string(),
  tone: macroToneSchema,
  useCount: z.number().int().nonnegative(),
  lastUsedAt: z.number().nullable(),
});

const listOutputSchema = z.object({
  macros: z.array(macroSchema),
  prefix: z.string(),
  showHoverRibbon: z.boolean(),
  autoOpenOnTrigger: z.boolean(),
  defaultAction: defaultActionSchema,
  insertMode: insertModeSchema,
  showAllSnippets: z.boolean(),
  synced: z.boolean(),
  error: z.string().nullable(),
  checkedAt: z.number(),
});

const mutationOutputSchema = z.object({
  ok: z.boolean(),
  error: z.string().nullable(),
  id: z.string().nullable(),
  list: listOutputSchema,
});

const starterPackOutputSchema = z.object({
  ok: z.boolean(),
  error: z.string().nullable(),
  createdCount: z.number().int().nonnegative(),
  skippedCount: z.number().int().nonnegative(),
  createdKeywords: z.array(z.string()),
  skippedKeywords: z.array(z.string()),
  list: listOutputSchema,
});

const settingsMutationOutputSchema = z.object({
  ok: z.boolean(),
  error: z.string().nullable(),
  list: listOutputSchema,
});

const snippetsViewSchema = z
  .object({
    owner: z.string().optional().default("device"),
    organization: z.string().nullable().optional().default(null),
    personal: z.array(z.record(z.string(), z.unknown())).optional().default([]),
    team: z.array(z.record(z.string(), z.unknown())).optional().default([]),
    sync: z.boolean().optional().default(false),
    mode: z.string().optional().default("immediate"),
    problem: z.string().optional().default(""),
  })
  .passthrough();

export const rpcContract = defineRpcContract({
  macros_list: {
    input: z.null(),
    output: listOutputSchema,
  },
  macros_create: {
    input: z.strictObject({
      name: z.string().trim().min(1).max(80),
      keyword: z.string().max(40),
      text: z.string().trim().min(1).max(4000),
      description: z.string().max(180).optional().default(""),
      pinned: z.boolean().optional().default(true),
    }),
    output: mutationOutputSchema,
  },
  macros_update: {
    input: z.strictObject({
      id: z.string().trim().min(1),
      name: z.string().trim().min(1).max(80),
      keyword: z.string().max(40),
      text: z.string().trim().min(1).max(4000),
      description: z.string().max(180).optional(),
      pinned: z.boolean().optional(),
    }),
    output: mutationOutputSchema,
  },
  macros_set_description: {
    input: z.strictObject({
      id: z.string().trim().min(1),
      description: z.string().max(180),
    }),
    output: mutationOutputSchema,
  },
  macros_toggle_pin: {
    input: z.strictObject({
      id: z.string().trim().min(1),
      pinned: z.boolean(),
    }),
    output: mutationOutputSchema,
  },
  macros_delete: {
    input: z.strictObject({
      id: z.string().trim().min(1),
    }),
    output: mutationOutputSchema,
  },
  macros_record_use: {
    input: z.strictObject({
      id: z.string().trim().min(1),
    }),
    output: z.object({
      ok: z.boolean(),
      useCount: z.number().int().nonnegative(),
    }),
  },
  macros_install_starter_pack: {
    input: z.null(),
    output: starterPackOutputSchema,
  },
  macros_update_settings: {
    input: z.strictObject({
      triggerPrefix: triggerPrefixSchema.optional(),
      showHoverRibbon: z.boolean().optional(),
      autoOpenOnTrigger: z.boolean().optional(),
      defaultAction: defaultActionSchema.optional(),
      insertMode: insertModeSchema.optional(),
      showAllSnippets: z.boolean().optional(),
    }),
    output: settingsMutationOutputSchema,
  },
});

export type SnippetsViewPayload = z.infer<typeof snippetsViewSchema>;

export type QuickMacrosDependencies = {
  readSnippets?: () => Promise<SnippetsViewPayload>;
  runSnippetCommand?: (input: {
    argv: string[];
    owner: string;
    organization: string | null;
  }) => Promise<unknown>;
};

function extractCreatedId(result: unknown): string | null {
  if (!result || typeof result !== "object") return null;
  const rec = result as Record<string, unknown>;
  if (typeof rec.id === "string" && rec.id.length > 0) return rec.id;
  if (rec.snippet && typeof rec.snippet === "object") {
    const nested = rec.snippet as Record<string, unknown>;
    if (typeof nested.id === "string" && nested.id.length > 0) return nested.id;
  }
  return null;
}

export async function registerQuickMacros(
  room: RoomPluginApi,
  dependencies: QuickMacrosDependencies = {},
) {
  const statsKey = "macro_stats_v1";
  const descriptionsKey = "macro_descriptions_v1";

  const readUsageMap = async (): Promise<MacroUsageMap> => {
    try {
      const stored = await room.storage.kv.get(statsKey);
      if (stored && typeof stored === "object" && !Array.isArray(stored)) {
        return stored as MacroUsageMap;
      }
    } catch {
      // Fall back to empty stats if storage cannot be read.
    }
    return {};
  };

  const writeUsageMap = async (map: MacroUsageMap): Promise<void> => {
    await room.storage.kv.set(statsKey, map);
  };

  const readDescriptionMap = async (): Promise<MacroDescriptionMap> => {
    try {
      const stored = await room.storage.kv.get(descriptionsKey);
      if (stored && typeof stored === "object" && !Array.isArray(stored)) {
        return stored as MacroDescriptionMap;
      }
    } catch {
      // Fall back to empty map if storage cannot be read.
    }
    return {};
  };

  const writeDescriptionMap = async (map: MacroDescriptionMap): Promise<void> => {
    await room.storage.kv.set(descriptionsKey, map);
  };

  const isPersonalSnippet = (view: SnippetsViewPayload, id: string): boolean =>
    (view.personal ?? []).some((row) => row.id === id);

  const isTeamSnippet = (view: SnippetsViewPayload, id: string): boolean =>
    (view.team ?? []).some((row) => row.id === id);

  const assertPersonalSnippet = (view: SnippetsViewPayload, id: string): void => {
    if (isPersonalSnippet(view, id)) return;
    if (isTeamSnippet(view, id)) {
      throw new Error("Team snippets are managed by your organization and cannot be modified here.");
    }
    throw new Error("Macro not found.");
  };

  const setStoredDescription = async (id: string, rawDescription: string): Promise<void> => {
    const cleaned = normalizeDescriptionInput(rawDescription);
    const map = await readDescriptionMap();
    if (cleaned) {
      map[id] = cleaned;
    } else {
      delete map[id];
    }
    await writeDescriptionMap(map);
  };

  const settings = room.settings.define({
    triggerPrefix: {
      type: "select",
      label: "Trigger prefix",
      description: "Prefix typed in the composer to open live macro autocomplete.",
      options: ["!", ";", "::"],
      experimental_optionLabels: {
        "!": "! (exclamation)",
        ";": "; (semicolon)",
        "::": ":: (double colon)",
      },
      default: "!",
    },
    showHoverRibbon: {
      type: "boolean",
      label: "Show hover quick-fire ribbon",
      description: "Display a zero-shift ribbon of keyword chips when hovering the Macros toolbar button.",
      default: true,
    },
    autoOpenOnTrigger: {
      type: "boolean",
      label: "Auto-open deck on trigger",
      description: "Open the floating Quick Macros deck automatically when typing the trigger prefix.",
      default: true,
    },
    defaultAction: {
      type: "select",
      label: "Default macro action",
      description: "Choose whether clicking a macro or pressing Enter inserts into the draft or sends immediately.",
      options: ["insert", "send"],
      experimental_optionLabels: {
        insert: "Insert into draft",
        send: "Send immediately",
      },
      default: "insert",
    },
    insertMode: {
      type: "select",
      label: "Insert format",
      description: "When inserting without sending, expand the full snippet text or insert only the trigger keyword.",
      options: ["expand", "keyword"],
      experimental_optionLabels: {
        expand: "Expand full snippet text",
        keyword: "Insert keyword only",
      },
      default: "expand",
    },
    showAllSnippets: {
      type: "boolean",
      label: "Include snippets without keywords",
      description: "List non-keyword Cloudroom snippets below your trigger macros in the deck.",
      default: true,
    },
  });

  let disposed = false;
  let currentSettings = await settings.get();

  const publishChanged = () => {
    if (disposed) return;
    try {
      room.realtime.publish("macros-changed", { checkedAt: Date.now() });
    } catch {
      // Ignore during teardown.
    }
  };

  settings.onChange((next) => {
    if (disposed) return;
    currentSettings = next;
    publishChanged();
  });

  async function readRawView(): Promise<SnippetsViewPayload> {
    if (dependencies.readSnippets) return dependencies.readSnippets();
    return room.sdk.plugins.callRpc({
      pluginId: "snippets",
      method: "view",
      input: "local",
      outputSchema: snippetsViewSchema,
    });
  }

  async function runSnippets(argv: string[], view: SnippetsViewPayload): Promise<unknown> {
    const payload = {
      argv,
      owner: view.owner || "device",
      organization: view.organization ?? null,
    };
    if (dependencies.runSnippetCommand) {
      return dependencies.runSnippetCommand(payload);
    }
    return room.sdk.plugins.callRpc({
      pluginId: "snippets",
      method: "run",
      input: payload,
      outputSchema: z.unknown(),
    });
  }

  async function fetchMacros() {
    const prefix = normalizePrefix(currentSettings.triggerPrefix);
    const showHoverRibbon = currentSettings.showHoverRibbon !== false;
    const autoOpenOnTrigger = currentSettings.autoOpenOnTrigger !== false;
    const defaultAction: DefaultAction = currentSettings.defaultAction === "send" ? "send" : "insert";
    const insertMode: InsertMode = currentSettings.insertMode === "keyword" ? "keyword" : "expand";
    const showAllSnippets = currentSettings.showAllSnippets !== false;

    try {
      const [view, usage, descriptions] = await Promise.all([
        readRawView(),
        readUsageMap(),
        readDescriptionMap(),
      ]);
      const macros = normalizeSnippets(
        view.personal ?? [],
        view.team ?? [],
        prefix,
        showAllSnippets,
        usage,
        descriptions,
      );
      return {
        macros,
        prefix,
        showHoverRibbon,
        autoOpenOnTrigger,
        defaultAction,
        insertMode,
        showAllSnippets,
        synced: Boolean(view.sync),
        error: view.problem ? view.problem : null,
        checkedAt: Date.now(),
      };
    } catch (err) {
      const message = err instanceof Error ? err.message : "Could not read Cloudroom Snippets.";
      return {
        macros: [],
        prefix,
        showHoverRibbon,
        autoOpenOnTrigger,
        defaultAction,
        insertMode,
        showAllSnippets,
        synced: false,
        error: message,
        checkedAt: Date.now(),
      };
    }
  }

  async function installStarterPack() {
    try {
      const prefix = normalizePrefix(currentSettings.triggerPrefix);
      const view = await readRawView();
      const existingKeywords = [
        ...(view.personal ?? []),
        ...(view.team ?? []),
      ].map((row) => (typeof row.keyword === "string" ? row.keyword : ""));

      const plan = planStarterPackInstall(existingKeywords, prefix);
      const descriptions = await readDescriptionMap();
      const createdKeywords: string[] = [];

      for (const item of plan.toCreate) {
        const argv = [
          "create",
          "--name",
          item.name,
          "--text",
          item.text,
          "--keyword",
          item.keyword,
        ];
        const created = await runSnippets(argv, view);
        const createdId = extractCreatedId(created);
        if (createdId) {
          if (item.pinned) {
            await runSnippets(["pin", createdId], view);
          }
          descriptions[createdId] = item.description;
        }
        createdKeywords.push(item.keyword);
      }

      if (createdKeywords.length > 0) {
        await writeDescriptionMap(descriptions);
        publishChanged();
      }

      return {
        ok: true,
        error: null,
        createdCount: createdKeywords.length,
        skippedCount: plan.skippedKeywords.length,
        createdKeywords,
        skippedKeywords: plan.skippedKeywords,
        list: await fetchMacros(),
      };
    } catch (err) {
      return {
        ok: false,
        error: err instanceof Error ? err.message : "Could not install Starter Pack.",
        createdCount: 0,
        skippedCount: 0,
        createdKeywords: [],
        skippedKeywords: [],
        list: await fetchMacros(),
      };
    }
  }

  room.rpc.register(rpcContract, {
    macros_list: () => fetchMacros(),

    macros_create: async ({ name, keyword, text, description, pinned }) => {
      try {
        const prefix = normalizePrefix(currentSettings.triggerPrefix);
        const view = await readRawView();
        const kw = normalizeKeywordInput(keyword, prefix);
        const argv = ["create", "--name", name.trim(), "--text", text.trim()];
        if (kw) argv.push("--keyword", kw);
        const created = await runSnippets(argv, view);
        const createdId = extractCreatedId(created);
        if (createdId) {
          if (pinned) {
            await runSnippets(["pin", createdId], view);
          }
          if (description) {
            await setStoredDescription(createdId, description);
          }
        }
        publishChanged();
        return { ok: true, error: null, id: createdId, list: await fetchMacros() };
      } catch (err) {
        return {
          ok: false,
          error: err instanceof Error ? err.message : "Could not create macro.",
          id: null,
          list: await fetchMacros(),
        };
      }
    },

    macros_update: async ({ id, name, keyword, text, description, pinned }) => {
      try {
        const prefix = normalizePrefix(currentSettings.triggerPrefix);
        const view = await readRawView();
        assertPersonalSnippet(view, id);
        const kw = normalizeKeywordInput(keyword, prefix);
        const argv = [
          "update",
          id,
          "--name",
          name.trim(),
          "--text",
          text.trim(),
          "--keyword",
          kw,
        ];
        await runSnippets(argv, view);
        if (typeof pinned === "boolean") {
          await runSnippets([pinned ? "pin" : "unpin", id], view);
        }
        if (typeof description === "string") {
          await setStoredDescription(id, description);
        }
        publishChanged();
        return { ok: true, error: null, id, list: await fetchMacros() };
      } catch (err) {
        return {
          ok: false,
          error: err instanceof Error ? err.message : "Could not update macro.",
          id: null,
          list: await fetchMacros(),
        };
      }
    },

    macros_set_description: async ({ id, description }) => {
      try {
        const view = await readRawView();
        if (!isPersonalSnippet(view, id) && !isTeamSnippet(view, id)) {
          throw new Error("Macro not found.");
        }
        await setStoredDescription(id, description);
        publishChanged();
        return { ok: true, error: null, id, list: await fetchMacros() };
      } catch (err) {
        return {
          ok: false,
          error: err instanceof Error ? err.message : "Could not save description.",
          id: null,
          list: await fetchMacros(),
        };
      }
    },

    macros_toggle_pin: async ({ id, pinned }) => {
      try {
        const view = await readRawView();
        assertPersonalSnippet(view, id);
        await runSnippets([pinned ? "pin" : "unpin", id], view);
        publishChanged();
        return { ok: true, error: null, id, list: await fetchMacros() };
      } catch (err) {
        return {
          ok: false,
          error: err instanceof Error ? err.message : "Could not update pin state.",
          id: null,
          list: await fetchMacros(),
        };
      }
    },

    macros_delete: async ({ id }) => {
      try {
        const view = await readRawView();
        assertPersonalSnippet(view, id);
        await runSnippets(["delete", id], view);
        const [usage, descriptions] = await Promise.all([readUsageMap(), readDescriptionMap()]);
        if (id in usage) {
          delete usage[id];
          await writeUsageMap(usage);
        }
        if (id in descriptions) {
          delete descriptions[id];
          await writeDescriptionMap(descriptions);
        }
        publishChanged();
        return { ok: true, error: null, id, list: await fetchMacros() };
      } catch (err) {
        return {
          ok: false,
          error: err instanceof Error ? err.message : "Could not delete macro.",
          id: null,
          list: await fetchMacros(),
        };
      }
    },

    macros_record_use: async ({ id }) => {
      try {
        const usage = await readUsageMap();
        const nextCount = (usage[id]?.useCount ?? 0) + 1;
        usage[id] = { useCount: nextCount, lastUsedAt: Date.now() };
        await writeUsageMap(usage);
        publishChanged();
        return { ok: true, useCount: nextCount };
      } catch {
        return { ok: false, useCount: 0 };
      }
    },

    macros_install_starter_pack: () => installStarterPack(),

    macros_update_settings: async (patch) => {
      try {
        const next = await settings.experimental_set(patch);
        currentSettings = next;
        publishChanged();
        return { ok: true, error: null, list: await fetchMacros() };
      } catch (err) {
        return {
          ok: false,
          error: err instanceof Error ? err.message : "Could not save settings.",
          list: await fetchMacros(),
        };
      }
    },
  });

  room.cli.register({
    name: "quick-macros",
    summary: "Inspect and manage Quick Macros synced with Cloudroom Snippets",
    commands: [
      {
        name: "status",
        summary: "Show live macros, descriptions, settings, and usage counts",
        usage: "room-cli quick-macros status [--json]",
      },
      {
        name: "describe",
        summary: "Set or clear a custom hover description for a macro by ID or keyword",
        usage: 'room-cli quick-macros describe <id-or-keyword> "<description>" | --clear [--json]',
      },
      {
        name: "starter-pack",
        summary: "Install the 5 generic Starter Pack macros without overwriting existing snippets",
        usage: "room-cli quick-macros starter-pack [--json]",
      },
    ],
    async run(argv) {
      const sub = argv[0] ?? "status";
      const asJson = argv.includes("--json");

      if (sub === "status") {
        const data = await fetchMacros();
        if (asJson) {
          return { exitCode: 0, stdout: JSON.stringify(data, null, 2) };
        }
        const lines = [
          `Quick Macros (${data.macros.length} loaded, prefix="${data.prefix}", default=${data.defaultAction}, ribbon=${data.showHoverRibbon ? "on" : "off"}, sync=${data.synced ? "on" : "off"})`,
          ...data.macros.map((m) => {
            const uses = m.useCount > 0 ? ` (${m.useCount}x)` : "";
            return `  ${m.pinned ? "★ " : "  "}${(m.keyword || "(no keyword)").padEnd(10)} ${m.name}${uses} — ${m.definition}`;
          }),
        ];
        if (data.error) lines.push(`  Note: ${data.error}`);
        return { exitCode: 0, stdout: lines.join("\n") };
      }

      if (sub === "describe") {
        const args = argv.slice(1).filter((a) => a !== "--json");
        const clear = args.includes("--clear");
        const positional = args.filter((a) => a !== "--clear");
        const target = positional[0]?.trim();
        const text = clear ? "" : positional.slice(1).join(" ").trim();
        if (!target || (!clear && !text)) {
          return {
            exitCode: 1,
            stderr: 'Usage: room-cli quick-macros describe <id-or-keyword> "<description>" | --clear',
          };
        }
        const data = await fetchMacros();
        const lower = target.toLowerCase();
        const match = data.macros.find(
          (m) => m.id === target || (m.keyword && m.keyword.toLowerCase() === lower),
        );
        if (!match) {
          return { exitCode: 1, stderr: `No macro found matching "${target}".` };
        }
        await setStoredDescription(match.id, text);
        publishChanged();
        const updated = await fetchMacros();
        const row = updated.macros.find((m) => m.id === match.id);
        if (asJson) {
          return { exitCode: 0, stdout: JSON.stringify({ ok: true, macro: row ?? null }, null, 2) };
        }
        return {
          exitCode: 0,
          stdout: clear
            ? `Cleared custom hover description for ${match.keyword || match.name}.`
            : `Updated hover description for ${match.keyword || match.name}: ${row?.definition ?? text}`,
        };
      }

      if (sub === "starter-pack") {
        const result = await installStarterPack();
        if (asJson) {
          return { exitCode: result.ok ? 0 : 1, stdout: JSON.stringify(result, null, 2) };
        }
        if (!result.ok) {
          return { exitCode: 1, stderr: result.error ?? "Could not install Starter Pack." };
        }
        const parts: string[] = [];
        if (result.createdCount > 0) {
          parts.push(`Added ${result.createdCount} starter macros: ${result.createdKeywords.join(", ")}`);
        }
        if (result.skippedCount > 0) {
          parts.push(`Skipped ${result.skippedCount} existing: ${result.skippedKeywords.join(", ")}`);
        }
        return {
          exitCode: 0,
          stdout: parts.join(". ") || "Starter Pack is already installed.",
        };
      }

      return {
        exitCode: 1,
        stderr: `Unknown subcommand: ${sub}. Use 'status', 'describe', or 'starter-pack'.`,
      };
    },
  });

  room.onDispose(() => {
    disposed = true;
  });
}

export default function plugin(room: RoomPluginApi) {
  return registerQuickMacros(room);
}
