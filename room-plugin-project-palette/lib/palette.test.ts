// Run: node --experimental-strip-types --test lib/palette.test.ts
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  NEUTRAL_DOT,
  PALETTE,
  PROJECT_COLOR_IDS,
  buildSidebarColorCss,
  getSwatch,
  normalizeColorValue,
  pickUnusedColorId,
  resolveEffectiveColors,
  resolveSwatch,
  sanitizeAssignments,
  type ProjectColorId,
  type SidebarColorCssOptions,
} from "./palette.ts";

const ALL_ON: SidebarColorCssOptions = { showColorDot: true, colorProjectTitle: true, colorThreadIcons: true, projectSeparator: "none" };
const V01_IDS = ["sky", "emerald", "amber", "rose", "violet", "cyan", "orange", "indigo", "lime", "pink", "teal", "slate"];
const ANY_ITEM = "[data-sidebar-sticky-project-item][data-sidebar-project-id] span.truncate[title]";
const SIBLING = "[data-sidebar-sticky-project-item] + [data-sidebar-sticky-project-item]";
const DOT_BASE = `${ANY_ITEM}::before { content: ""; display: inline-block; width: 7px; height: 7px; border-radius: 9999px; margin-right: 6px; vertical-align: middle; transform: translateY(-0.5px); background-color: currentColor; }`;
const NEUTRAL_RULES = DOT_BASE;

// Independent WCAG implementation so the tests do not trust the module's own math.
function luminance(hex: string): number {
  const channels = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
  const [r, g, b] = channels.map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}
const HEX6 = /^#[0-9a-f]{6}$/;

test("palette has 24 unique ids in the declared order and keeps every v0.1 id", () => {
  assert.deepEqual(PALETTE.map((s) => s.id), [...PROJECT_COLOR_IDS]);
  assert.equal(PROJECT_COLOR_IDS.length, 24);
  assert.equal(new Set(PROJECT_COLOR_IDS).size, 24);
  assert.equal(new Set(PALETTE.map((s) => s.name)).size, 24, "names are unique");
  for (const id of V01_IDS) assert.ok(getSwatch(id), `v0.1 id ${id} still exists`);
  assert.equal(PROJECT_COLOR_IDS[0], "crimson");
  assert.equal(PROJECT_COLOR_IDS[23], "slate");
});

test("title text meets 4.5:1 contrast on both sidebar backgrounds", () => {
  for (const s of PALETTE) {
    for (const c of [s.lightText, s.lightDot, s.darkText, s.darkDot]) assert.match(c, HEX6, `${s.id} ${c}`);
    assert.ok(contrast(s.lightText, "#f4f4f4") >= 4.5, `${s.id} light ${contrast(s.lightText, "#f4f4f4").toFixed(2)}`);
    assert.ok(contrast(s.darkText, "#101010") >= 4.5, `${s.id} dark ${contrast(s.darkText, "#101010").toFixed(2)}`);
  }
});

test("getSwatch returns null for unknown, empty and inherited keys", () => {
  assert.equal(getSwatch("sky")?.name, "Sky Blue");
  assert.equal(getSwatch("#3b82f6"), null, "getSwatch is palette-only");
  for (const bad of [null, undefined, "", "nope", "toString", "__proto__"]) assert.equal(getSwatch(bad), null);
});

test("normalizeColorValue accepts palette ids and #rrggbb, rejects everything else", () => {
  assert.equal(normalizeColorValue("teal"), "teal");
  assert.equal(normalizeColorValue("#3B82F6"), "#3b82f6");
  assert.equal(normalizeColorValue("#abcdef"), "#abcdef");
  for (const bad of ["#fff", "#gggggg", "javascript:", "3b82f6", "#3b82f6 ", " #3b82f6", "#3b82f6ff", "#3b82f6\n", "Teal", "", null, undefined, 7, {}, "toString"]) {
    assert.equal(normalizeColorValue(bad), null, JSON.stringify(bad));
  }
});

test("resolveSwatch derives accessible text and visible dots for any custom hex", () => {
  for (const hex of ["#ffff00", "#ffffff", "#000000", "#808080", "#00ff00", "#3b82f6", "#FF00FF", "#101010", "#f4f4f4", "#0000ff"]) {
    const s = resolveSwatch(hex);
    assert.ok(s, hex);
    assert.equal(s.id, hex.toLowerCase());
    assert.equal(s.name, hex.toUpperCase());
    for (const c of [s.lightText, s.lightDot, s.darkText, s.darkDot]) assert.match(c, HEX6, `${hex} -> ${c}`);
    assert.ok(contrast(s.lightText, "#f4f4f4") >= 4.5, `${hex} lightText ${s.lightText} ${contrast(s.lightText, "#f4f4f4").toFixed(2)}`);
    assert.ok(contrast(s.darkText, "#101010") >= 4.5, `${hex} darkText ${s.darkText} ${contrast(s.darkText, "#101010").toFixed(2)}`);
    assert.ok(contrast(s.lightDot, "#f4f4f4") >= 3, `${hex} lightDot ${s.lightDot}`);
    assert.ok(contrast(s.darkDot, "#101010") >= 3, `${hex} darkDot ${s.darkDot}`);
  }
});

test("resolveSwatch keeps a custom color unchanged where it already passes and keeps its hue", () => {
  const blue = resolveSwatch("#1d4ed8")!;
  assert.equal(blue.lightText, "#1d4ed8", "already >= 4.5:1 on light");
  assert.equal(blue.lightDot, "#1d4ed8");
  const yellow = resolveSwatch("#ffff00")!;
  assert.equal(yellow.darkText, "#ffff00", "already >= 4.5:1 on dark");
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(yellow.lightText.slice(i, i + 2), 16));
  assert.ok(r === g && b < r, `darkened yellow stays yellow: ${yellow.lightText}`);
});

test("resolveSwatch returns the curated swatch for palette ids and null for invalid values", () => {
  assert.equal(resolveSwatch("violet"), getSwatch("violet"));
  for (const bad of [null, undefined, "", "#fff", "#gggggg", "javascript:", "toString"]) assert.equal(resolveSwatch(bad), null);
});

test("pickUnusedColorId picks the first unused color", () => {
  assert.equal(pickUnusedColorId({}), "crimson");
  assert.equal(pickUnusedColorId({ a: "crimson", b: "rose" }), "coral");
  assert.equal(pickUnusedColorId({ a: "rose" }), "crimson");
});

test("pickUnusedColorId ignores the excluded project's own color", () => {
  assert.equal(pickUnusedColorId({ a: "crimson", b: "rose" }, "a"), "crimson");
  assert.equal(pickUnusedColorId({ a: "crimson", b: "rose" }, "b"), "rose");
});

test("pickUnusedColorId ignores invalid stored colors and custom hex", () => {
  assert.equal(pickUnusedColorId({ a: "not-a-color" }), "crimson");
  assert.equal(pickUnusedColorId({ a: "#dc2626" }), "crimson");
});

test("pickUnusedColorId wraps to the least-used color when all 24 are taken", () => {
  const full: Record<string, string> = {};
  PROJECT_COLOR_IDS.forEach((id, i) => (full[`p${i}`] = id));
  assert.equal(pickUnusedColorId(full), "crimson", "all used once -> first in palette order");
  full.extra1 = "crimson";
  full.extra2 = "rose";
  assert.equal(pickUnusedColorId(full), "coral", "crimson and rose used twice -> coral");
  assert.equal(pickUnusedColorId(full, "extra1"), "crimson", "excluding extra1 puts crimson back to one use");
});

test("resolveEffectiveColors neutral mode returns only explicit valid assignments", () => {
  const stored = { a: "rose", b: "bogus", "bad id": "sky", c: "#AABBCC", d: "#abc" };
  assert.deepEqual(resolveEffectiveColors(stored, ["a", "b", "c"], "neutral"), { a: "rose", c: "#aabbcc" });
});

test("resolveEffectiveColors auto-unused fills visible projects with unused colors in order", () => {
  const stored = { a: "crimson" };
  const snapshot = JSON.stringify(stored);
  const out = resolveEffectiveColors(stored, ["b", "a", "c", "bad id", "b"], "auto-unused");
  assert.deepEqual(out, { a: "crimson", b: "rose", c: "coral" });
  assert.equal(JSON.stringify(stored), snapshot, "stored assignments are not mutated");
  const again = resolveEffectiveColors(stored, ["b", "a", "c"], "auto-unused");
  assert.deepEqual(again, out, "deterministic");
});

test("resolveEffectiveColors auto-unused never duplicates until the palette is exhausted", () => {
  const ids = Array.from({ length: 26 }, (_, i) => `p${i}`);
  const out = resolveEffectiveColors({}, ids, "auto-unused");
  const first24 = ids.slice(0, 24).map((id) => out[id]);
  assert.equal(new Set(first24).size, 24);
  assert.equal(out.p24, "crimson");
  assert.equal(out.p25, "rose");
});

test("sanitizeAssignments drops non-objects, invalid ids and unknown colors; normalizes hex", () => {
  assert.deepEqual(sanitizeAssignments(null), {});
  assert.deepEqual(sanitizeAssignments(["sky"]), {});
  assert.deepEqual(
    sanitizeAssignments({ ok: "teal", hex: "#3B82F6", short: "#fff", js: "javascript:", "x\"]{}": "sky", y: 3, ["a".repeat(129)]: "sky" }),
    { ok: "teal", hex: "#3b82f6" },
  );
});

test("buildSidebarColorCss emits light and dark rules for title, dot and icons", () => {
  const css = buildSidebarColorCss({ proj_1: "violet" }, ALL_ON);
  const v = getSwatch("violet")!;
  const item = '[data-sidebar-sticky-project-item][data-sidebar-project-id="proj_1"] span.truncate[title]';
  assert.ok(css.includes(`html:not(.dark) ${item} { color: ${v.lightText}; }`));
  assert.ok(css.includes(`html.dark ${item} { color: ${v.darkText}; }`));
  assert.ok(css.includes(`html:not(.dark) ${item}::before { background-color: ${v.lightDot}; }`));
  assert.ok(css.includes(`html.dark ${item}::before { background-color: ${v.darkDot}; }`));
  for (const target of ['[data-icon="Laptop"]', '[data-icon="Cloud"]', '[data-icon="Server"]', "[data-sidebar-thread-computer-use-icon]"]) {
    for (const theme of ["html:not(.dark)", "html.dark"]) {
      assert.ok(css.includes(`${theme} [data-sidebar-thread-id][data-sidebar-project-id="proj_1"] ~ * ${target}`), `${theme} ${target}`);
    }
  }
  assert.ok(css.includes(`color: ${v.lightDot} !important; opacity: 1 !important;`));
  assert.ok(css.includes(`color: ${v.darkDot} !important; opacity: 1 !important;`));
});

test("buildSidebarColorCss gives every project a neutral default dot that colored projects override", () => {
  assert.equal(NEUTRAL_DOT, "currentColor");
  const css = buildSidebarColorCss({ b: "teal", a: "#3b82f6" }, ALL_ON);
  const lines = css.split("\n");
  assert.equal(lines.filter((l) => l === DOT_BASE).length, 1, "emitted once");
  assert.ok(!css.includes("transparent"), "no hollow gutter any more");
  const firstDot = lines.findIndex((l) => l.includes('data-sidebar-project-id="') && l.includes("::before { background-color: #"));
  assert.ok(lines.indexOf(DOT_BASE) < firstDot, "per-project dot colors come after the neutral rule");
  const custom = resolveSwatch("#3b82f6")!;
  const itemA = '[data-sidebar-sticky-project-item][data-sidebar-project-id="a"] span.truncate[title]';
  assert.ok(lines.includes(`html:not(.dark) ${itemA}::before { background-color: ${custom.lightDot}; }`));
  assert.ok(lines.includes(`html.dark ${itemA}::before { background-color: ${custom.darkDot}; }`));
  for (const l of lines.filter((l) => l.includes('data-sidebar-project-id="') && l.includes("::before"))) {
    assert.ok(/^html(:not\(\.dark\)|\.dark) /.test(l), `per-project dot rule is theme-scoped: ${l}`);
    assert.ok(!/width|margin/.test(l), `per-project dot rule only sets color: ${l}`);
  }
});

test("buildSidebarColorCss emits the neutral dot with no colored projects, and no dot with dots off", () => {
  assert.equal(buildSidebarColorCss({}, ALL_ON), NEUTRAL_RULES, "uncolored sidebars still get the neutral dot");
  assert.ok(!buildSidebarColorCss({ a: "teal" }, { ...ALL_ON, showColorDot: false }).includes("::before"), "no dot with dots off");
  assert.equal(buildSidebarColorCss({}, { ...ALL_ON, showColorDot: false }), "");
});

test("buildSidebarColorCss projectSeparator emits spacing, hairline or nothing", () => {
  const NO_DOT = { ...ALL_ON, showColorDot: false };
  const spacing = buildSidebarColorCss({}, { ...NO_DOT, projectSeparator: "spacing" });
  assert.equal(spacing, `${SIBLING} { margin-top: 8px; padding-top: 4px; }`);
  const hairline = buildSidebarColorCss({}, { ...NO_DOT, projectSeparator: "hairline" });
  assert.equal(
    hairline,
    `${SIBLING} { margin-top: 8px; padding-top: 8px; border-top: 1px solid color-mix(in srgb, currentColor 8%, transparent); }`,
  );
  assert.equal(buildSidebarColorCss({}, { ...NO_DOT, projectSeparator: "none" }), "");
  const withColors = buildSidebarColorCss({ p: "teal" }, { ...ALL_ON, projectSeparator: "hairline" });
  assert.ok(withColors.includes("border-top: 1px solid") && withColors.includes("span.truncate[title] { color:"));
});

test("buildSidebarColorCss sanitizes project ids and unknown colors", () => {
  const evil = 'x"] , body { display:none } [a="';
  const css = buildSidebarColorCss(
    { [evil]: "sky", "has space": "sky", good: "nope" as ProjectColorId, short: "#fff" as `#${string}`, js: "javascript:" as ProjectColorId },
    ALL_ON,
  );
  assert.equal(css, NEUTRAL_RULES, "only the neutral dot rules; nothing per project");
  assert.ok(!css.includes("display:none"));
});

test("buildSidebarColorCss respects each toggle", () => {
  const colors = { p: "teal" as const };
  const off = { ...ALL_ON, showColorDot: false, colorProjectTitle: false, colorThreadIcons: false };
  const onlyTitle = buildSidebarColorCss(colors, { ...off, colorProjectTitle: true });
  assert.ok(onlyTitle.includes("span.truncate[title] { color:"));
  assert.ok(!onlyTitle.includes("::before"));
  assert.ok(!onlyTitle.includes("data-sidebar-thread-id"));

  const onlyDot = buildSidebarColorCss(colors, { ...off, showColorDot: true });
  assert.ok(onlyDot.includes("::before"));
  assert.ok(!onlyDot.includes("span.truncate[title] { color:"));
  assert.ok(!onlyDot.includes("data-sidebar-thread-id"));

  const onlyIcons = buildSidebarColorCss(colors, { ...off, colorThreadIcons: true });
  assert.ok(onlyIcons.includes("data-sidebar-thread-id"));
  assert.ok(!onlyIcons.includes("::before"));
  assert.ok(!onlyIcons.includes("span.truncate[title] { color:"));

  assert.equal(buildSidebarColorCss(colors, off), "");
});
