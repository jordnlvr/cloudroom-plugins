import assert from "node:assert/strict";
import test from "node:test";
import {
  STARTER_PACK_MACROS,
  classifyMacroTone,
  computeMacroDraftReplacement,
  detectTrailingTrigger,
  filterAndRankMacros,
  findKeywordRanges,
  normalizeDescriptionInput,
  normalizeKeywordInput,
  normalizePrefix,
  normalizeSnippets,
  planStarterPackInstall,
  resolveMacroDescription,
  summarizeMacroText,
} from "./macros.ts";

test("detectTrailingTrigger matches !, ;, and :: triggers while ignoring punctuation and URLs", () => {
  assert.deepEqual(detectTrailingTrigger("!", "!"), { from: 0, to: 1, raw: "!", query: "" });
  assert.deepEqual(detectTrailingTrigger("!rev", "!"), { from: 0, to: 4, raw: "!rev", query: "rev" });
  assert.deepEqual(detectTrailingTrigger("please check ;pl", ";"), {
    from: 13,
    to: 16,
    raw: ";pl",
    query: "pl",
  });
  assert.deepEqual(detectTrailingTrigger("line one\n::fix", "::"), {
    from: 9,
    to: 14,
    raw: "::fix",
    query: "fix",
  });

  assert.equal(detectTrailingTrigger("Great job!", "!"), null);
  assert.equal(detectTrailingTrigger("!review ", "!"), null);
  assert.equal(detectTrailingTrigger("https://example.com/!foo", "!"), null);
  assert.equal(detectTrailingTrigger("std::vector", "::"), null);
  assert.equal(detectTrailingTrigger("", "!"), null);
});

test("normalizePrefix and normalizeKeywordInput format keywords cleanly for any prefix", () => {
  assert.equal(normalizePrefix(""), "!");
  assert.equal(normalizePrefix(" ; "), ";");
  assert.equal(normalizePrefix("::"), "::");

  assert.equal(normalizeKeywordInput("ship", "!"), "!ship");
  assert.equal(normalizeKeywordInput("!UI Pass", "!"), "!ui-pass");
  assert.equal(normalizeKeywordInput("!!review", "!"), "!review");
  assert.equal(normalizeKeywordInput("!review", ";"), ";review");
  assert.equal(normalizeKeywordInput("::plan", "::"), "::plan");
  assert.equal(normalizeKeywordInput("   ", "!"), "");
});

test("classifyMacroTone prioritizes keyword intent over incidental body words", () => {
  assert.equal(classifyMacroTone("!ship", "Ship & Verify", "update handoff notes"), "ship");
  assert.equal(classifyMacroTone("!review", "Code Review", "check bugs"), "audit");
  assert.equal(classifyMacroTone("!plain", "Plain-English Summary", "5 bullets"), "plain");
  assert.equal(classifyMacroTone("!plan", "Architecture Plan", "outline steps"), "design");
  assert.equal(classifyMacroTone("!fix", "Root-Cause Fix", "reproduce bug"), "auto");
  assert.equal(classifyMacroTone("!wrap", "Session Wrap", "closeout checklist"), "closeout");
  assert.equal(classifyMacroTone("!notes", "Meeting Notes", "capture action items"), "custom");
});

test("resolveMacroDescription uses custom description when set and falls back to clean summary", () => {
  const longBody =
    "Review the current diff thoroughly for correctness, edge cases, regressions, security issues, and missing tests before merging.";
  assert.equal(
    resolveMacroDescription("  Audit diff before merge  ", longBody),
    "Audit diff before merge",
  );
  const fallback = resolveMacroDescription("", longBody);
  assert.ok(fallback.length <= 128);
  assert.ok(fallback.startsWith("Review the current diff"));
  assert.equal(normalizeDescriptionInput("a".repeat(220)).length, 180);
});

test("summarizeMacroText truncates cleanly on word boundary", () => {
  const longText =
    "Verify every modified module with strict TypeScript checking, unit tests, production bundle build, and a clean git diff inspection.";
  const summary = summarizeMacroText(longText, 50);
  assert.ok(summary.endsWith("…"));
  assert.ok(summary.length <= 50);
});

test("normalizeSnippets merges custom hover descriptions and usage stats in deterministic order", () => {
  const rows = [
    {
      id: "s-review",
      name: "Code Review",
      keyword: "!review",
      text: "Audit the diff for bugs and missing tests.",
      pinned: true,
      tags: ["quality"],
    },
    {
      id: "s-plan",
      name: "Architecture Plan",
      keyword: "!plan",
      text: "Outline the plan before editing.",
      pinned: true,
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
  ];

  const macros = normalizeSnippets(
    rows,
    [],
    "!",
    true,
    { "s-plan": { useCount: 4, lastUsedAt: 1000 } },
    { "s-review": "Custom hover note for code review" },
  );

  assert.equal(macros[0]?.keyword, "!plan"); // higher useCount among pinned
  const review = macros.find((m) => m.id === "s-review");
  assert.equal(review?.description, "Custom hover note for code review");
  assert.equal(review?.definition, "Custom hover note for code review");

  const plan = macros.find((m) => m.id === "s-plan");
  assert.equal(plan?.description, "");
  assert.equal(plan?.definition, "Outline the plan before editing.");

  const filteredByDesc = filterAndRankMacros(macros, "custom hover", "!");
  assert.equal(filteredByDesc[0]?.id, "s-review");

  const pinnedOnly = filterAndRankMacros(macros, "", "!", true);
  assert.equal(pinnedOnly.length, 2);
});

test("planStarterPackInstall skips existing keywords and uses active trigger prefix", () => {
  assert.equal(STARTER_PACK_MACROS.length, 5);

  const fresh = planStarterPackInstall([], "!");
  assert.deepEqual(
    fresh.toCreate.map((m) => m.keyword),
    ["!review", "!ship", "!plain", "!plan", "!fix"],
  );
  assert.deepEqual(fresh.skippedKeywords, []);

  const partial = planStarterPackInstall(["!SHIP", "!plain", "!custom"], "!");
  assert.deepEqual(
    partial.toCreate.map((m) => m.keyword),
    ["!review", "!plan", "!fix"],
  );
  assert.deepEqual(partial.skippedKeywords, ["!ship", "!plain"]);

  const semi = planStarterPackInstall([";fix"], ";");
  assert.deepEqual(
    semi.toCreate.map((m) => m.keyword),
    [";review", ";ship", ";plain", ";plan"],
  );
  assert.deepEqual(semi.skippedKeywords, [";fix"]);
});

test("computeMacroDraftReplacement replaces trailing trigger and preserves earlier mentions", () => {
  const macro = { keyword: "!review", text: "Review the diff carefully." };
  const mentions = [{ from: 0, to: 8, id: "m1" }];
  const trigger = detectTrailingTrigger("@file.ts !re", "!");
  assert.ok(trigger);

  const expanded = computeMacroDraftReplacement("@file.ts !re", mentions, macro, trigger, "expand");
  assert.equal(expanded.text, "@file.ts Review the diff carefully. ");
  assert.deepEqual(expanded.mentions, mentions);

  const kwOnly = computeMacroDraftReplacement("@file.ts !re", mentions, macro, trigger, "keyword");
  assert.equal(kwOnly.text, "@file.ts !review ");

  const appended = computeMacroDraftReplacement("Looks good", [], macro, null, "expand");
  assert.equal(appended.text, "Looks good Review the diff carefully. ");
});

test("findKeywordRanges highlights standalone keywords only", () => {
  const ranges = findKeywordRanges("please !review and !ship not!review", ["!review", "!ship"]);
  assert.deepEqual(ranges, [
    { from: 7, to: 14 },
    { from: 19, to: 24 },
  ]);
});
