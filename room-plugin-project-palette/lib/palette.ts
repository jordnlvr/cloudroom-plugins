// Project Palette colors and pure helpers shared by server.ts, app.tsx and lib/palette.test.ts.
// Keep this file free of imports and TS-only runtime syntax so `node --experimental-strip-types` can run its tests.

export const PROJECT_COLOR_IDS = [
  "crimson",
  "rose",
  "coral",
  "orange",
  "tangerine",
  "amber",
  "gold",
  "olive",
  "lime",
  "green",
  "emerald",
  "mint",
  "teal",
  "cyan",
  "cerulean",
  "sky",
  "blue",
  "indigo",
  "violet",
  "purple",
  "orchid",
  "magenta",
  "pink",
  "slate",
] as const;

export type ProjectColorId = (typeof PROJECT_COLOR_IDS)[number];

/** A palette id, or a custom color stored as lowercase `#rrggbb`. */
export type ProjectColorValue = ProjectColorId | `#${string}`;

export type ProjectSeparator = "none" | "spacing" | "hairline";

export type DefaultColorMode = "neutral" | "auto-unused";

export interface ProjectColorSwatch {
  /** Palette id, or the lowercase `#rrggbb` value for a custom color. */
  id: ProjectColorValue;
  name: string;
  /** Title text on the light sidebar (#f4f4f4); >= 4.5:1 contrast. */
  lightText: string;
  /** Dot and thread-icon color on the light sidebar. */
  lightDot: string;
  /** Title text on the dark sidebar (#101010); >= 4.5:1 contrast. */
  darkText: string;
  /** Dot and thread-icon color on the dark sidebar. */
  darkDot: string;
}

export const PALETTE: readonly ProjectColorSwatch[] = [
  { id: "crimson", name: "Crimson", lightText: "#b91c1c", lightDot: "#dc2626", darkText: "#fca5a5", darkDot: "#f87171" },
  { id: "rose", name: "Rose", lightText: "#be123c", lightDot: "#e11d48", darkText: "#fda4af", darkDot: "#fb7185" },
  { id: "coral", name: "Coral", lightText: "#b4472f", lightDot: "#ec6a4c", darkText: "#fdb4a0", darkDot: "#fb8a6e" },
  { id: "orange", name: "Orange", lightText: "#c2410c", lightDot: "#ea580c", darkText: "#fdba74", darkDot: "#fb923c" },
  { id: "tangerine", name: "Tangerine", lightText: "#a8500a", lightDot: "#f28a1e", darkText: "#fdc58a", darkDot: "#f9a54a" },
  { id: "amber", name: "Amber", lightText: "#92400e", lightDot: "#d97706", darkText: "#fcd34d", darkDot: "#fbbf24" },
  { id: "gold", name: "Gold", lightText: "#854d0e", lightDot: "#ca8a04", darkText: "#fde047", darkDot: "#facc15" },
  { id: "olive", name: "Olive", lightText: "#4d5a12", lightDot: "#7c8a1a", darkText: "#d9e07a", darkDot: "#bfc84a" },
  { id: "lime", name: "Lime", lightText: "#3f6212", lightDot: "#65a30d", darkText: "#bef264", darkDot: "#a3e635" },
  { id: "green", name: "Forest Green", lightText: "#15803d", lightDot: "#16a34a", darkText: "#86efac", darkDot: "#4ade80" },
  { id: "emerald", name: "Emerald", lightText: "#047857", lightDot: "#059669", darkText: "#6ee7b7", darkDot: "#34d399" },
  { id: "mint", name: "Mint", lightText: "#0d7d62", lightDot: "#2fbf93", darkText: "#99f6d4", darkDot: "#5eddb4" },
  { id: "teal", name: "Teal", lightText: "#0f766e", lightDot: "#0d9488", darkText: "#5eead4", darkDot: "#2dd4bf" },
  { id: "cyan", name: "Cyan", lightText: "#0e7490", lightDot: "#0891b2", darkText: "#67e8f9", darkDot: "#22d3ee" },
  { id: "cerulean", name: "Cerulean", lightText: "#006a91", lightDot: "#007ba7", darkText: "#6cc8ec", darkDot: "#2fb0e0" },
  { id: "sky", name: "Sky Blue", lightText: "#0369a1", lightDot: "#0284c7", darkText: "#7dd3fc", darkDot: "#38bdf8" },
  { id: "blue", name: "Cobalt Blue", lightText: "#1d4ed8", lightDot: "#2563eb", darkText: "#93c5fd", darkDot: "#60a5fa" },
  { id: "indigo", name: "Indigo", lightText: "#4338ca", lightDot: "#4f46e5", darkText: "#a5b4fc", darkDot: "#818cf8" },
  { id: "violet", name: "Violet", lightText: "#6d28d9", lightDot: "#7c3aed", darkText: "#c4b5fd", darkDot: "#a78bfa" },
  { id: "purple", name: "Purple", lightText: "#7e22ce", lightDot: "#9333ea", darkText: "#d8b4fe", darkDot: "#c084fc" },
  { id: "orchid", name: "Orchid", lightText: "#8e3a9e", lightDot: "#b052c0", darkText: "#e2b3ec", darkDot: "#d08ae0" },
  { id: "magenta", name: "Magenta", lightText: "#a21caf", lightDot: "#c026d3", darkText: "#f0abfc", darkDot: "#e879f9" },
  { id: "pink", name: "Pink", lightText: "#be185d", lightDot: "#db2777", darkText: "#f9a8d4", darkDot: "#f472b6" },
  { id: "slate", name: "Silver", lightText: "#475569", lightDot: "#64748b", darkText: "#e2e8f0", darkDot: "#cbd5e1" },
];

/** Project ids allowed into stored keys and generated CSS selectors. */
export const PROJECT_ID_PATTERN = /^[a-zA-Z0-9_-]+$/;

const SWATCH_BY_ID: ReadonlyMap<string, ProjectColorSwatch> = new Map(PALETTE.map((s) => [s.id, s]));

export function isProjectColorId(value: unknown): value is ProjectColorId {
  return typeof value === "string" && SWATCH_BY_ID.has(value);
}

export function isValidProjectId(value: unknown): value is string {
  return typeof value === "string" && value.length <= 128 && PROJECT_ID_PATTERN.test(value);
}

/** Palette swatches only; use `resolveSwatch` for values that may be custom hex. */
export function getSwatch(colorId: string | null | undefined): ProjectColorSwatch | null {
  return (colorId && SWATCH_BY_ID.get(colorId)) || null;
}

/** Custom colors: exactly `#rrggbb`. */
export const HEX_COLOR_PATTERN = /^#[0-9a-f]{6}$/i;

/** Exact palette id, or a `#rrggbb` color normalized to lowercase; anything else is null. */
export function normalizeColorValue(value: unknown): ProjectColorValue | null {
  if (isProjectColorId(value)) return value;
  if (typeof value === "string" && value.length === 7 && HEX_COLOR_PATTERN.test(value)) {
    return value.toLowerCase() as `#${string}`;
  }
  return null;
}

const LIGHT_SIDEBAR = "#f4f4f4";
const DARK_SIDEBAR = "#101010";
const TEXT_CONTRAST = 4.5;
const DOT_CONTRAST = 3;

function channelLuminance(c: number): number {
  return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}

/** WCAG relative luminance of a `#rrggbb` color. */
export function relativeLuminance(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((i) => channelLuminance(parseInt(hex.slice(i, i + 2), 16) / 255));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** WCAG contrast ratio between two `#rrggbb` colors (1–21). */
export function contrastRatio(a: string, b: string): number {
  const la = relativeLuminance(a);
  const lb = relativeLuminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

function hexToHsl(hex: string): [number, number, number] {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  if (max === min) return [0, 0, l];
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  const h = max === r ? (g - b) / d + (g < b ? 6 : 0) : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return [h / 6, s, l];
}

function hslToHex(h: number, s: number, l: number): string {
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  const hue = (t: number) => {
    const x = t < 0 ? t + 1 : t > 1 ? t - 1 : t;
    if (x < 1 / 6) return p + (q - p) * 6 * x;
    if (x < 1 / 2) return q;
    if (x < 2 / 3) return p + (q - p) * (2 / 3 - x) * 6;
    return p;
  };
  const rgb = s === 0 ? [l, l, l] : [hue(h + 1 / 3), hue(h), hue(h - 1 / 3)];
  return `#${rgb.map((c) => Math.round(Math.min(1, Math.max(0, c)) * 255).toString(16).padStart(2, "0")).join("")}`;
}

/**
 * Keep `hex` if it already meets `min` contrast on `bg`; otherwise binary-search HSL lightness
 * toward black (light bg) or white (dark bg) and return the closest checked hex that passes.
 * Only values whose rounded hex was measured as passing are returned, so the guarantee holds.
 */
function fitContrast(hex: string, bg: string, min: number, towardWhite: boolean): string {
  if (contrastRatio(hex, bg) >= min) return hex;
  const [h, s, l0] = hexToHsl(hex);
  let good = towardWhite ? 1 : 0;
  let bad = l0;
  for (let i = 0; i < 24; i++) {
    const mid = (good + bad) / 2;
    if (contrastRatio(hslToHex(h, s, mid), bg) >= min) good = mid;
    else bad = mid;
  }
  return hslToHex(h, s, good);
}

/** Accessible light/dark text and dot colors derived from any `#rrggbb` base color. */
function deriveCustomSwatch(hex: `#${string}`): ProjectColorSwatch {
  return {
    id: hex,
    name: hex.toUpperCase(),
    lightText: fitContrast(hex, LIGHT_SIDEBAR, TEXT_CONTRAST, false),
    lightDot: fitContrast(hex, LIGHT_SIDEBAR, DOT_CONTRAST, false),
    darkText: fitContrast(hex, DARK_SIDEBAR, TEXT_CONTRAST, true),
    darkDot: fitContrast(hex, DARK_SIDEBAR, DOT_CONTRAST, true),
  };
}

/** Palette swatch for a named id, a derived accessible swatch for `#rrggbb`, else null. */
export function resolveSwatch(value: string | null | undefined): ProjectColorSwatch | null {
  const normalized = normalizeColorValue(value);
  if (!normalized) return null;
  return getSwatch(normalized) ?? deriveCustomSwatch(normalized as `#${string}`);
}

/** Keep only own entries with a valid project id and a palette id or `#rrggbb` (normalized lowercase). */
export function sanitizeAssignments(raw: unknown): Record<string, ProjectColorValue> {
  const out: Record<string, ProjectColorValue> = {};
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return out;
  for (const key of Object.keys(raw)) {
    const value = normalizeColorValue((raw as Record<string, unknown>)[key]);
    if (isValidProjectId(key) && value) out[key] = value;
  }
  return out;
}

/**
 * First palette color no other project uses. When all are taken, the least-used color
 * (ties broken by palette order), so the result is deterministic. Custom hex colors never count.
 */
export function pickUnusedColorId(assignments: Record<string, string>, excludeProjectId?: string): ProjectColorId {
  const counts = new Map<string, number>();
  for (const projectId of Object.keys(assignments)) {
    if (projectId === excludeProjectId) continue;
    const colorId = assignments[projectId];
    if (isProjectColorId(colorId)) counts.set(colorId, (counts.get(colorId) ?? 0) + 1);
  }
  let best: ProjectColorId = PROJECT_COLOR_IDS[0];
  let bestCount = Number.POSITIVE_INFINITY;
  for (const id of PROJECT_COLOR_IDS) {
    const count = counts.get(id) ?? 0;
    if (count < bestCount) {
      best = id;
      bestCount = count;
    }
  }
  return best;
}

/**
 * Explicit assignments, plus (in "auto-unused" mode) an unused palette color for each uncolored
 * visible project, filled in visible order. Never mutates `assignments`.
 */
export function resolveEffectiveColors(
  assignments: Record<string, string>,
  visibleProjectIds: readonly string[],
  defaultMode: DefaultColorMode,
): Record<string, ProjectColorValue> {
  const effective = sanitizeAssignments(assignments);
  if (defaultMode !== "auto-unused") return effective;
  for (const projectId of visibleProjectIds) {
    if (!isValidProjectId(projectId) || Object.hasOwn(effective, projectId)) continue;
    effective[projectId] = pickUnusedColorId(effective);
  }
  return effective;
}

export interface SidebarColorCssOptions {
  showColorDot: boolean;
  colorProjectTitle: boolean;
  colorThreadIcons: boolean;
  projectSeparator: ProjectSeparator;
}

const ANY_PROJECT_ITEM = "[data-sidebar-sticky-project-item][data-sidebar-project-id] span.truncate[title]";
const PROJECT_SIBLING = "[data-sidebar-sticky-project-item] + [data-sidebar-sticky-project-item]";
const PROJECT_ITEM =(id: string) => `[data-sidebar-sticky-project-item][data-sidebar-project-id="${id}"] span.truncate[title]`;
const THREAD_ICON_TARGETS = [
  '[data-icon="Laptop"]',
  '[data-icon="Cloud"]',
  '[data-icon="Server"]',
  "[data-sidebar-thread-computer-use-icon]",
];
const threadIconSelectors = (theme: string, id: string) =>
  THREAD_ICON_TARGETS.map((t) => `${theme} [data-sidebar-thread-id][data-sidebar-project-id="${id}"] ~ * ${t}`).join(",\n");

/** Default dot for uncolored projects matches the project title's own text color across every theme. */
export const NEUTRAL_DOT = "currentColor" as const;

/**
 * Pure CSS for the sidebar. Skips invalid project ids and unknown colors; "" when nothing applies.
 * With dots on, every project title gets a neutral default dot matching its own text color so all
 * titles share one straight left edge; colored projects override only the dot color.
 */
export function buildSidebarColorCss(
  effectiveColors: Record<string, ProjectColorValue>,
  opts: SidebarColorCssOptions,
): string {
  const rules: string[] = [];
  if (opts.projectSeparator === "spacing") {
    rules.push(`${PROJECT_SIBLING} { margin-top: 8px; padding-top: 4px; }`);
  } else if (opts.projectSeparator === "hairline") {
    rules.push(
      `${PROJECT_SIBLING} { margin-top: 8px; padding-top: 8px; border-top: 1px solid color-mix(in srgb, currentColor 8%, transparent); }`,
    );
  }
  const colored: [string, ProjectColorSwatch][] = [];
  for (const projectId of Object.keys(effectiveColors).sort()) {
    if (!isValidProjectId(projectId)) continue;
    const swatch = resolveSwatch(effectiveColors[projectId]);
    if (swatch) colored.push([projectId, swatch]);
  }
  if (opts.showColorDot) {
    rules.push(
      `${ANY_PROJECT_ITEM}::before { content: ""; display: inline-block; width: 7px; height: 7px; border-radius: 9999px; margin-right: 6px; vertical-align: middle; transform: translateY(-0.5px); background-color: ${NEUTRAL_DOT}; }`,
    );
  }
  for (const [projectId, swatch] of colored) {
    const item = PROJECT_ITEM(projectId);
    if (opts.colorProjectTitle) {
      rules.push(`html:not(.dark) ${item} { color: ${swatch.lightText}; }`);
      rules.push(`html.dark ${item} { color: ${swatch.darkText}; }`);
    }
    if (opts.showColorDot) {
      rules.push(`html:not(.dark) ${item}::before { background-color: ${swatch.lightDot}; }`);
      rules.push(`html.dark ${item}::before { background-color: ${swatch.darkDot}; }`);
    }
    if (opts.colorThreadIcons) {
      rules.push(`${threadIconSelectors("html:not(.dark)", projectId)} { color: ${swatch.lightDot} !important; opacity: 1 !important; }`);
      rules.push(`${threadIconSelectors("html.dark", projectId)} { color: ${swatch.darkDot} !important; opacity: 1 !important; }`);
    }
  }
  return rules.join("\n");
}
