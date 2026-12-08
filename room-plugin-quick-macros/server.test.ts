import assert from "node:assert/strict";
import test, { type TestContext } from "node:test";
import { createFakePluginHost } from "@cloudroom-dev/plugin-sdk/testing";
import { registerQuickMacros, type SnippetsViewPayload } from "./server.ts";

function createFakeSnippetStore(
  initialPersonal?: Array<{
    id: string;
    name: string;
    keyword: string;
    text: string;
    pinned: boolean;
    tags: string[];
  }>,
  initialTeam?: Array<{
    id: string;
    name: string;
    keyword: string;
    text: string;
    pinned: boolean;
    tags: string[];
  }>,
) {
  const state = {
    personal: initialPersonal ?? [
      {
        id: "s-review",
        name: "Code Review",
        keyword: "!review",
        text: "Review the current diff thoroughly for bugs, edge cases, and missing tests.",
        pinned: true,
        tags: ["quality"],
      },
      {
        id: "s-plain",
        name: "Plain-English Summary",
        keyword: "!plain",
        text: "Pause and summarize in 5 short plain-English bullets.",
        pinned: false,
        tags: [],
      },
      {
        id: "s-nokw",
        name: "Release Note Template",
        keyword: "",
        text: "Shipped today with zero regressions.",
        pinned: false,
        tags: [],
      },
    ],
    team: initialTeam ?? [
      {
        id: "t-sec",
        name: "Security Check",
        keyword: "!sec",
        text: "Audit auth boundaries, secret handling, and input validation.",
        pinned: false,
        tags: ["security"],
      },
    ],
    commands: [] as string[][],
  };

  let seq = 1;

  const readSnippets = async (): Promise<SnippetsViewPayload> => ({
    owner: "user-1",
    organization: "acme",
    personal: state.personal.map((item) => ({ ...item })),
    team: state.team.map((item) => ({ ...item })),
    sync: true,
    mode: "immediate",
    problem: "",
  });

  const runSnippetCommand = async ({ argv }: { argv: string[] }) => {
    state.commands.push(argv);
    const [action] = argv;
    const flag = (name: string) => {
      const idx = argv.indexOf(name);
      return idx >= 0 ? argv[idx + 1] ?? "" : "";
    };
    if (action === "create") {
      const created = {
        id: `s-created-${seq++}`,
        name: flag("--name"),
        keyword: flag("--keyword"),
        text: flag("--text"),
        pinned: false,
        tags: [],
      };
      state.personal.push(created);
      return created;
    }
    if (action === "update") {
      const target = state.personal.find((x) => x.id === argv[1]);
      if (!target) throw new Error("Not found");
      target.name = flag("--name") || target.name;
      target.keyword = flag("--keyword");
      target.text = flag("--text") || target.text;
      return target;
    }
    if (action === "pin" || action === "unpin") {
      const target = state.personal.find((x) => x.id === argv[1]);
      if (!target) throw new Error("Not found");
      target.pinned = action === "pin";
      return target;
    }
    if (action === "delete") {
      state.personal = state.personal.filter((x) => x.id !== argv[1]);
      return { ok: true };
    }
    throw new Error(`Unexpected action ${action}`);
  };

  return { state, readSnippets, runSnippetCommand };
}

test("CRUD RPCs manage macros, custom hover descriptions, usage counts, and cleanup", async (context: TestContext) => {
  const fake = createFakeSnippetStore();
  const { bb, harness } = createFakePluginHost({ pluginId: "quick-macros" });
  context.after(() => harness.lifecycle.dispose());
  await registerQuickMacros(bb, {
    readSnippets: fake.readSnippets,
    runSnippetCommand: fake.runSnippetCommand,
  });

  // Create with custom hover description + auto-pin
  const created = (await harness.callRpc("macros_create", {
    name: "Deploy Check",
    keyword: "deploy",
    text: "Run pre-deploy checks and verify staging health endpoints.",
    description: "Pre-deploy staging health check",
    pinned: true,
  })) as {
    ok: boolean;
    id: string;
    list: {
      macros: Array<{
        id: string;
        keyword: string;
        pinned: boolean;
        description: string;
        definition: string;
      }>;
    };
  };
  assert.equal(created.ok, true);
  assert.ok(created.id);
  const deployRow = created.list.macros.find((m) => m.id === created.id);
  assert.equal(deployRow?.keyword, "!deploy");
  assert.equal(deployRow?.pinned, true);
  assert.equal(deployRow?.description, "Pre-deploy staging health check");
  assert.equal(deployRow?.definition, "Pre-deploy staging health check");

  // Record usage twice
  const u1 = (await harness.callRpc("macros_record_use", { id: created.id })) as {
    ok: boolean;
    useCount: number;
  };
  const u2 = (await harness.callRpc("macros_record_use", { id: created.id })) as {
    ok: boolean;
    useCount: number;
  };
  assert.equal(u1.useCount, 1);
  assert.equal(u2.useCount, 2);

  // Update body and clear custom description -> reverts definition to auto-summary
  const updated = (await harness.callRpc("macros_update", {
    id: created.id,
    name: "Release Gate",
    keyword: "!release",
    text: "Run typecheck, tests, and production build before tagging.",
    description: "",
    pinned: false,
  })) as {
    ok: boolean;
    list: {
      macros: Array<{
        id: string;
        keyword: string;
        pinned: boolean;
        description: string;
        definition: string;
        useCount: number;
      }>;
    };
  };
  assert.equal(updated.ok, true);
  const updatedRow = updated.list.macros.find((m) => m.id === created.id);
  assert.equal(updatedRow?.keyword, "!release");
  assert.equal(updatedRow?.pinned, false);
  assert.equal(updatedRow?.description, "");
  assert.equal(updatedRow?.definition, "Run typecheck, tests, and production build before tagging.");
  assert.equal(updatedRow?.useCount, 2);

  // Set custom hover description on a team snippet without mutating team snippet body
  const teamDesc = (await harness.callRpc("macros_set_description", {
    id: "t-sec",
    description: "Quick OWASP + secret scan",
  })) as {
    ok: boolean;
    list: { macros: Array<{ id: string; description: string; definition: string }> };
  };
  assert.equal(teamDesc.ok, true);
  const teamRow = teamDesc.list.macros.find((m) => m.id === "t-sec");
  assert.equal(teamRow?.description, "Quick OWASP + secret scan");
  assert.equal(teamRow?.definition, "Quick OWASP + secret scan");

  // Toggle pin back on
  const repinned = (await harness.callRpc("macros_toggle_pin", {
    id: created.id,
    pinned: true,
  })) as { ok: boolean; list: { macros: Array<{ id: string; pinned: boolean }> } };
  assert.equal(repinned.ok, true);
  assert.equal(repinned.list.macros.find((m) => m.id === created.id)?.pinned, true);

  // Delete cleans up snippet, usage stats, and stored description
  await harness.callRpc("macros_set_description", { id: created.id, description: "Temp note" });
  const deleted = (await harness.callRpc("macros_delete", { id: created.id })) as {
    ok: boolean;
    list: { macros: Array<{ id: string }> };
  };
  assert.equal(deleted.ok, true);
  assert.equal(deleted.list.macros.some((m) => m.id === created.id), false);

  const storedDescriptions = (await bb.storage.kv.get("macro_descriptions_v1")) as Record<string, string>;
  assert.equal(created.id in storedDescriptions, false);
  assert.equal(storedDescriptions["t-sec"], "Quick OWASP + secret scan");
});

test("Starter Pack installs 5 generic macros and never overwrites existing snippets", async (context: TestContext) => {
  const fake = createFakeSnippetStore(
    [
      {
        id: "user-ship",
        name: "My Custom Ship",
        keyword: "!ship",
        text: "Custom user ship workflow that must stay untouched.",
        pinned: true,
        tags: [],
      },
    ],
    [],
  );
  const { bb, harness } = createFakePluginHost({ pluginId: "quick-macros" });
  context.after(() => harness.lifecycle.dispose());
  await registerQuickMacros(bb, {
    readSnippets: fake.readSnippets,
    runSnippetCommand: fake.runSnippetCommand,
  });

  const first = (await harness.callRpc("macros_install_starter_pack", null)) as {
    ok: boolean;
    createdCount: number;
    skippedCount: number;
    createdKeywords: string[];
    skippedKeywords: string[];
    list: { macros: Array<{ keyword: string; name: string; text: string; description: string; pinned: boolean }> };
  };
  assert.equal(first.ok, true);
  assert.equal(first.createdCount, 4);
  assert.equal(first.skippedCount, 1);
  assert.deepEqual(first.skippedKeywords, ["!ship"]);
  assert.deepEqual(first.createdKeywords, ["!review", "!plain", "!plan", "!fix"]);

  // Verify existing user !ship was never overwritten
  const ship = first.list.macros.find((m) => m.keyword === "!ship");
  assert.equal(ship?.name, "My Custom Ship");
  assert.equal(ship?.text, "Custom user ship workflow that must stay untouched.");

  // Verify newly added starter macros are pinned and carry crisp custom hover descriptions
  const review = first.list.macros.find((m) => m.keyword === "!review");
  assert.equal(review?.pinned, true);
  assert.ok((review?.description.length ?? 0) > 10);

  // Re-running Starter Pack is idempotent
  const second = (await harness.callRpc("macros_install_starter_pack", null)) as {
    ok: boolean;
    createdCount: number;
    skippedCount: number;
  };
  assert.equal(second.ok, true);
  assert.equal(second.createdCount, 0);
  assert.equal(second.skippedCount, 5);
});

test("macros_update_settings persists trigger prefix, hover ribbon, autocomplete, and default action", async (context: TestContext) => {
  const fake = createFakeSnippetStore([], []);
  const { bb, harness } = createFakePluginHost({ pluginId: "quick-macros" });
  context.after(() => harness.lifecycle.dispose());
  await registerQuickMacros(bb, {
    readSnippets: fake.readSnippets,
    runSnippetCommand: fake.runSnippetCommand,
  });

  const updated = (await harness.callRpc("macros_update_settings", {
    triggerPrefix: "::",
    showHoverRibbon: false,
    autoOpenOnTrigger: false,
    defaultAction: "send",
    insertMode: "keyword",
    showAllSnippets: false,
  })) as {
    ok: boolean;
    list: {
      prefix: string;
      showHoverRibbon: boolean;
      autoOpenOnTrigger: boolean;
      defaultAction: string;
      insertMode: string;
      showAllSnippets: boolean;
    };
  };

  assert.equal(updated.ok, true);
  assert.equal(updated.list.prefix, "::");
  assert.equal(updated.list.showHoverRibbon, false);
  assert.equal(updated.list.autoOpenOnTrigger, false);
  assert.equal(updated.list.defaultAction, "send");
  assert.equal(updated.list.insertMode, "keyword");
  assert.equal(updated.list.showAllSnippets, false);
});

test("CLI supports status, describe, starter-pack, and rejects unknown subcommands", async (context: TestContext) => {
  const fake = createFakeSnippetStore();
  const { bb, harness } = createFakePluginHost({ pluginId: "quick-macros" });
  context.after(() => harness.lifecycle.dispose());
  await registerQuickMacros(bb, {
    readSnippets: fake.readSnippets,
    runSnippetCommand: fake.runSnippetCommand,
  });

  const descRes = await harness.runCli([
    "describe",
    "!review",
    "Audit diff and list bugs by severity",
    "--json",
  ]);
  assert.equal(descRes.exitCode, 0);
  const descJson = JSON.parse(descRes.stdout ?? "{}");
  assert.equal(descJson.macro.description, "Audit diff and list bugs by severity");

  const clearRes = await harness.runCli(["describe", "!review", "--clear"]);
  assert.equal(clearRes.exitCode, 0);

  const starterRes = await harness.runCli(["starter-pack", "--json"]);
  assert.equal(starterRes.exitCode, 0);
  const starterJson = JSON.parse(starterRes.stdout ?? "{}");
  assert.equal(starterJson.createdCount, 3); // !ship, !plan, !fix (!review & !plain existed)
  assert.equal(starterJson.skippedCount, 2);

  const statusRes = await harness.runCli(["status", "--json"]);
  assert.equal(statusRes.exitCode, 0);
  const statusJson = JSON.parse(statusRes.stdout ?? "{}");
  assert.equal(statusJson.macros.length, 7);

  const badRes = await harness.runCli(["unknown-cmd"]);
  assert.equal(badRes.exitCode, 1);
});

test("server blocks team snippet mutations, rejects whitespace inputs, and surfaces KV write errors", async (context: TestContext) => {
  const fake = createFakeSnippetStore();
  const { bb, harness } = createFakePluginHost({ pluginId: "quick-macros" });
  context.after(() => harness.lifecycle.dispose());
  await registerQuickMacros(bb, {
    readSnippets: fake.readSnippets,
    runSnippetCommand: fake.runSnippetCommand,
  });

  // Team snippet mutations are blocked server-side before reaching runSnippets
  const beforeCmdCount = fake.state.commands.length;
  const teamUpdate = (await harness.callRpc("macros_update", {
    id: "t-sec",
    name: "Tampered",
    keyword: "!sec",
    text: "Tampered body",
  })) as { ok: boolean; error: string | null };
  assert.equal(teamUpdate.ok, false);
  assert.match(teamUpdate.error ?? "", /team snippets/i);

  const teamPin = (await harness.callRpc("macros_toggle_pin", {
    id: "t-sec",
    pinned: true,
  })) as { ok: boolean; error: string | null };
  assert.equal(teamPin.ok, false);

  const teamDelete = (await harness.callRpc("macros_delete", { id: "t-sec" })) as {
    ok: boolean;
    error: string | null;
  };
  assert.equal(teamDelete.ok, false);
  assert.equal(fake.state.commands.length, beforeCmdCount);

  // Unknown snippet ID cannot write stray description entries
  const unknownDesc = (await harness.callRpc("macros_set_description", {
    id: "missing-id",
    description: "Should fail",
  })) as { ok: boolean; error: string | null };
  assert.equal(unknownDesc.ok, false);

  // Whitespace-only name or text fails strict Zod validation
  await assert.rejects(
    () =>
      harness.callRpc("macros_create", {
        name: "   ",
        keyword: "!blank",
        text: "Valid body",
        pinned: true,
      }),
  );
  await assert.rejects(
    () =>
      harness.callRpc("macros_create", {
        name: "Valid Name",
        keyword: "!blank",
        text: "   \n\t  ",
        pinned: true,
      }),
  );

  // KV persistence failures surface ok: false instead of silent success
  const origSet = bb.storage.kv.set.bind(bb.storage.kv);
  bb.storage.kv.set = async () => {
    throw new Error("Disk full");
  };
  try {
    const failedDesc = (await harness.callRpc("macros_set_description", {
      id: "s-review",
      description: "Will fail to persist",
    })) as { ok: boolean; error: string | null };
    assert.equal(failedDesc.ok, false);
    assert.match(failedDesc.error ?? "", /disk full/i);

    const failedUse = (await harness.callRpc("macros_record_use", { id: "s-review" })) as {
      ok: boolean;
      useCount: number;
    };
    assert.equal(failedUse.ok, false);
  } finally {
    bb.storage.kv.set = origSet;
  }
});

test("RPC macros_list degrades gracefully if snippets RPC fails", async (context: TestContext) => {
  const { bb, harness } = createFakePluginHost({ pluginId: "quick-macros" });
  context.after(() => harness.lifecycle.dispose());
  await registerQuickMacros(bb, {
    readSnippets: async () => {
      throw new Error("Snippets plugin disabled");
    },
  });

  const res = (await harness.callRpc("macros_list", null)) as {
    macros: unknown[];
    error: string | null;
  };
  assert.deepEqual(res.macros, []);
  assert.equal(res.error, "Snippets plugin disabled");
});
