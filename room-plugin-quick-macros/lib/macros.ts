export type MacroTone = "closeout" | "ship" | "design" | "audit" | "plain" | "auto" | "custom";

export type TriggerPrefix = "!" | ";" | "::";

export const TRIGGER_PREFIX_OPTIONS: readonly TriggerPrefix[] = ["!", ";", "::"];

export type InsertMode = "expand" | "keyword";

export type DefaultAction = "insert" | "send";

export type MacroItem = {
  id: string;
  name: string;
  keyword: string;
  text: string;
  pinned: boolean;
  scope: "personal" | "team";
  tags: string[];
  summary: string;
  /** Custom user-entered short hover description (empty string when unset). */
  description: string;
  /** Resolved hover description: custom description when set, otherwise a crisp auto-summary. */
  definition: string;
  tone: MacroTone;
  useCount: number;
  lastUsedAt: number | null;
};

export type MacroUsageMap = Record<string, { useCount: number; lastUsedAt: number }>;

export type MacroDescriptionMap = Record<string, string>;

export type TriggerMatch = {
  from: number;
  to: number;
  raw: string;
  query: string;
};

export type MentionRange = {
  from: number;
  to: number;
  [key: string]: unknown;
};

export type StarterMacroTemplate = {
  slug: string;
  name: string;
  description: string;
  text: string;
  pinned: boolean;
};

export const STARTER_PACK_MACROS: readonly StarterMacroTemplate[] = [
  {
    slug: "review",
    name: "Code Review",
    description: "Audit the current diff for bugs, edge cases, security issues, and missing tests.",
    text: "Review the current diff thoroughly for correctness, edge cases, regressions, security issues, and missing tests. List concrete findings ordered by severity with file and line references, then summarize whether it is ready to merge.",
    pinned: true,
  },
  {
    slug: "ship",
    name: "Ship & Verify",
    description: "Run typecheck, tests, and build, inspect the diff, and verify release readiness.",
    text: "Verify this change end-to-end: run typecheck, unit tests, and production build, inspect the git diff for unintended edits or debug leftovers, update relevant docs, and report exact verification results.",
    pinned: true,
  },
  {
    slug: "plain",
    name: "Plain-English Summary",
    description: "Summarize progress in 5 short, jargon-free bullets with risks and next steps.",
    text: "Pause and summarize in 5 short plain-English bullets: what changed, what value it delivers, what was actually verified, any remaining risk or gap, and what (if anything) you need from me.",
    pinned: true,
  },
  {
    slug: "plan",
    name: "Architecture Plan",
    description: "Outline key files, design trade-offs, edge cases, and test plan before editing.",
    text: "Before editing any files, outline a concise implementation plan: key files to touch, core architectural choices and trade-offs, edge cases to handle, and how we will verify the result.",
    pinned: true,
  },
  {
    slug: "fix",
    name: "Root-Cause Fix",
    description: "Reproduce the failure, isolate the root cause, fix cleanly, and add a regression test.",
    text: "Diagnose and fix this issue from first principles: reproduce the failure, identify the exact root cause rather than masking symptoms, implement a minimal clean fix, add a regression test, and verify the suite passes.",
    pinned: true,
  },
];

const whitespaceRe = /\s/;
const tokenCharRe = /^[A-Za-z0-9_-]*$/;
const leadingPrefixStripRe = /^[!;:]+/;

export function normalizePrefix(prefix: string | undefined | null): string {
  const trimmed = (prefix ?? "!").trim();
  return trimmed.length > 0 ? trimmed.slice(0, 3) : "!";
}

/**
 * Ensures user-entered keywords are cleanly formatted for the active prefix
 * (e.g. "ship" -> "!ship", "!UI Pass" -> "!ui-pass", ";;review" -> ";review").
 */
export function normalizeKeywordInput(raw: string, prefix = "!"): string {
  const p = normalizePrefix(prefix);
  const cleaned = raw.trim().replace(/\s+/g, "-").replace(/[^A-Za-z0-9_!;: -]/g, "");
  if (!cleaned) return "";
  let bare = cleaned;
  while (bare.startsWith(p)) {
    bare = bare.slice(p.length);
  }
  bare = bare.replace(leadingPrefixStripRe, "").replace(/[^A-Za-z0-9_-]/g, "");
  if (!bare) return "";
  return `${p}${bare.toLowerCase()}`;
}

export function normalizeDescriptionInput(raw: string | undefined | null): string {
  if (!raw) return "";
  return raw.replace(/\s+/g, " ").trim().slice(0, 180);
}

function matchToneFromString(hay: string): MacroTone | null {
  const lower = hay.toLowerCase();
  if (/(^|[^a-z])(wrap|archive|settle|closeout|handoff)([^a-z]|$)/.test(lower)) return "closeout";
  if (/(^|[^a-z])(ship|deploy|release|publish|merge)([^a-z]|$)/.test(lower)) return "ship";
  if (/(^|[^a-z])(uipass|ui\/ux|ui|ux|design|plan|architect|layout|screenshot|visual)([^a-z]|$)/.test(lower)) return "design";
  if (/(^|[^a-z])(audit|review|verify|check|security|lint|test)([^a-z]|$)/.test(lower)) return "audit";
  if (/(^|[^a-z])(plain|summary|bullets|tldr|explain|brief|recap)([^a-z]|$)/.test(lower)) return "plain";
  if (/(^|[^a-z])(auto|autonomous|hands-off|fix|debug|bug|refactor|build)([^a-z]|$)/.test(lower)) return "auto";
  return null;
}

/**
 * Classifies a macro into a subtle semantic accent tone for rapid visual scanning.
 * Checks keyword first, then label, then body text so explicit intent always wins.
 */
export function classifyMacroTone(keyword: string, name: string, text: string): MacroTone {
  return (
    matchToneFromString(keyword) ??
    matchToneFromString(name) ??
    matchToneFromString(text) ??
    "custom"
  );
}

/**
 * Produces a crisp 1-line human summary for a snippet body.
 */
export function summarizeMacroText(text: string, maxLen = 96): string {
  const single = text.replace(/\s+/g, " ").trim();
  if (single.length <= maxLen) return single;
  const cut = single.slice(0, maxLen - 1);
  const lastSpace = cut.lastIndexOf(" ");
  return `${(lastSpace > 40 ? cut.slice(0, lastSpace) : cut).trimEnd()}…`;
}

/**
 * Resolves the short hover description: user-defined custom description when present,
 * otherwise a clean auto-summary derived from the macro body.
 */
export function resolveMacroDescription(customDescription: string | undefined | null, text: string): string {
  const cleaned = normalizeDescriptionInput(customDescription);
  if (cleaned) return cleaned;
  return summarizeMacroText(text, 128);
}

/**
 * Detects a trailing macro trigger at the end of `text`, e.g. "!", "!wr", "fix this ::pl".
 * Ignores mid-word punctuation like "Great job!" or URLs like "https://a.com/!foo".
 */
export function detectTrailingTrigger(text: string, prefix = "!"): TriggerMatch | null {
  const p = normalizePrefix(prefix);
  if (!text || !p) return null;

  const idx = text.lastIndexOf(p);
  if (idx === -1) return null;

  if (idx > 0 && !whitespaceRe.test(text[idx - 1]!)) return null;

  const after = text.slice(idx + p.length);
  if (!tokenCharRe.test(after)) return null;

  return {
    from: idx,
    to: text.length,
    raw: text.slice(idx),
    query: after.toLowerCase(),
  };
}

/**
 * Finds all valid standalone keyword occurrences in `text` for subtle composer highlighting.
 */
export function findKeywordRanges(
  text: string,
  keywords: readonly string[],
): Array<{ from: number; to: number }> {
  if (!text || keywords.length === 0) return [];
  const unique = [...new Set(keywords.map((k) => k.trim()).filter(Boolean))].sort(
    (a, b) => b.length - a.length,
  );
  if (unique.length === 0) return [];

  const ranges: Array<{ from: number; to: number }> = [];
  for (const kw of unique) {
    let pos = 0;
    while (pos <= text.length - kw.length) {
      const idx = text.indexOf(kw, pos);
      if (idx === -1) break;
      const beforeOk = idx === 0 || whitespaceRe.test(text[idx - 1]!);
      const end = idx + kw.length;
      const afterOk = end === text.length || whitespaceRe.test(text[end]!);
      if (beforeOk && afterOk) {
        ranges.push({ from: idx, to: end });
        pos = end;
      } else {
        pos = idx + 1;
      }
    }
  }
  ranges.sort((a, b) => a.from - b.from || b.to - a.to);

  const clean: Array<{ from: number; to: number }> = [];
  let cursor = 0;
  for (const r of ranges) {
    if (r.from >= cursor) {
      clean.push(r);
      cursor = r.to;
    }
  }
  return clean;
}

/**
 * Normalizes raw snippet rows from Cloudroom's built-in `snippets` plugin
 * and merges local usage stats and custom hover descriptions.
 */
export function normalizeSnippets(
  personal: ReadonlyArray<Record<string, unknown>>,
  team: ReadonlyArray<Record<string, unknown>>,
  prefix = "!",
  showAllSnippets = true,
  usage: MacroUsageMap = {},
  descriptions: MacroDescriptionMap = {},
): MacroItem[] {
  const p = normalizePrefix(prefix);
  const items: MacroItem[] = [];
  const seen = new Set<string>();

  const ingest = (rows: ReadonlyArray<Record<string, unknown>>, scope: "personal" | "team") => {
    for (const row of rows) {
      const id = typeof row.id === "string" ? row.id : "";
      const name = typeof row.name === "string" ? row.name.trim() : "";
      const text = typeof row.text === "string" ? row.text.trim() : "";
      const keyword = typeof row.keyword === "string" ? row.keyword.trim() : "";
      if (!id || !text || seen.has(id)) continue;
      if (!showAllSnippets && !keyword) continue;
      seen.add(id);
      const stat = usage[id];
      const customDescription = normalizeDescriptionInput(descriptions[id]);
      items.push({
        id,
        name: name || keyword || "Untitled snippet",
        keyword,
        text,
        pinned: Boolean(row.pinned),
        scope,
        tags: Array.isArray(row.tags) ? row.tags.filter((t): t is string => typeof t === "string") : [],
        summary: summarizeMacroText(text),
        description: customDescription,
        definition: resolveMacroDescription(customDescription, text),
        tone: classifyMacroTone(keyword, name, text),
        useCount: stat?.useCount ?? 0,
        lastUsedAt: stat?.lastUsedAt ?? null,
      });
    }
  };

  ingest(personal, "personal");
  ingest(team, "team");

  return items.sort((a, b) => {
    if (a.pinned !== b.pinned) return a.pinned ? -1 : 1;
    const aHasPrefix = a.keyword.startsWith(p);
    const bHasPrefix = b.keyword.startsWith(p);
    if (aHasPrefix !== bHasPrefix) return aHasPrefix ? -1 : 1;
    if (a.useCount !== b.useCount) return b.useCount - a.useCount;
    const aHasKw = a.keyword.length > 0;
    const bHasKw = b.keyword.length > 0;
    if (aHasKw !== bHasKw) return aHasKw ? -1 : 1;
    return (a.keyword || a.name).localeCompare(b.keyword || b.name);
  });
}

/**
 * Filters and ranks macros against the user's typed query (without leading prefix).
 */
export function filterAndRankMacros(
  macros: readonly MacroItem[],
  query: string,
  prefix = "!",
  onlyPinned = false,
): MacroItem[] {
  const p = normalizePrefix(prefix);
  const q = query.trim().toLowerCase();
  const pool = onlyPinned ? macros.filter((m) => m.pinned) : macros;

  if (!q) return [...pool];

  const scored: Array<{ item: MacroItem; score: number }> = [];
  for (const item of pool) {
    const kw = item.keyword.toLowerCase();
    const kwBare = kw.startsWith(p.toLowerCase()) ? kw.slice(p.length) : kw;
    const name = item.name.toLowerCase();
    const desc = item.definition.toLowerCase();
    const text = item.text.toLowerCase();
    const tags = item.tags.join(" ").toLowerCase();

    let score = 0;
    if (kwBare === q || kw === q) score = 100;
    else if (kwBare.startsWith(q) || kw.startsWith(q)) score = 80;
    else if (name.startsWith(q)) score = 60;
    else if (kwBare.includes(q) || name.includes(q)) score = 45;
    else if (desc.includes(q)) score = 30;
    else if (tags.includes(q) || text.includes(q)) score = 20;

    if (score > 0) {
      if (item.pinned) score += 8;
      if (kw.startsWith(p.toLowerCase())) score += 4;
      score += Math.min(6, item.useCount);
      scored.push({ item, score });
    }
  }

  scored.sort(
    (a, b) =>
      b.score - a.score ||
      (a.item.keyword || a.item.name).localeCompare(b.item.keyword || b.item.name),
  );
  return scored.map((entry) => entry.item);
}

/**
 * Computes which Starter Pack macros should be added without ever overwriting
 * existing snippets that share the same normalized keyword.
 */
export function planStarterPackInstall(
  existingKeywords: readonly string[],
  prefix = "!",
): {
  toCreate: Array<StarterMacroTemplate & { keyword: string }>;
  skippedKeywords: string[];
} {
  const p = normalizePrefix(prefix);
  const existingSet = new Set(
    existingKeywords.map((kw) => kw.trim().toLowerCase()).filter(Boolean),
  );
  const toCreate: Array<StarterMacroTemplate & { keyword: string }> = [];
  const skippedKeywords: string[] = [];

  for (const tpl of STARTER_PACK_MACROS) {
    const keyword = `${p}${tpl.slug}`;
    if (existingSet.has(keyword.toLowerCase())) {
      skippedKeywords.push(keyword);
    } else {
      toCreate.push({ ...tpl, keyword });
    }
  }
  return { toCreate, skippedKeywords };
}

/**
 * Computes the next composer text + mention ranges when applying a macro.
 * Replaces a trailing trigger if present; otherwise appends cleanly with spacing.
 */
export function computeMacroDraftReplacement<TMention extends MentionRange>(
  currentText: string,
  currentMentions: readonly TMention[],
  macro: Pick<MacroItem, "keyword" | "text">,
  trigger: TriggerMatch | null,
  insertMode: InsertMode = "expand",
): { text: string; mentions: TMention[] } {
  const payload =
    insertMode === "keyword" && macro.keyword
      ? `${macro.keyword} `
      : `${macro.text} `;

  if (trigger) {
    const before = currentText.slice(0, trigger.from);
    const after = currentText.slice(trigger.to);
    const nextText = `${before}${payload}${after}`;
    const delta = payload.length - (trigger.to - trigger.from);
    const nextMentions = currentMentions
      .filter((m) => m.to <= trigger.from || m.from >= trigger.to)
      .map((m) =>
        m.from >= trigger.to
          ? { ...m, from: m.from + delta, to: m.to + delta }
          : m,
      );
    return { text: nextText, mentions: nextMentions };
  }

  const needsSpace = currentText.length > 0 && !whitespaceRe.test(currentText[currentText.length - 1]!);
  const sep = needsSpace ? " " : "";
  return {
    text: `${currentText}${sep}${payload}`,
    mentions: [...currentMentions],
  };
}
