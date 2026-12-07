// room-plugin-project-palette frontend entry — compiled by `room-cli plugin build` into dist/app.js + dist/app.css.
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import {
  definePluginApp,
  experimental_useSidebarThreads,
  useRealtime,
  useRealtimeConnectionState,
  useRoomNavigate,
  useRpc,
  useSettings,
} from "@cloudroom-dev/plugin-sdk/app";
import { toast } from "sonner";
import type { rpcContract } from "./server";
import { Button } from "@/components/ui/button";
import { Icon } from "@/components/ui/icon";
import { cn } from "@/lib/utils";
import {
  PALETTE,
  buildSidebarColorCss,
  isProjectColorId,
  isValidProjectId,
  normalizeColorValue,
  resolveEffectiveColors,
  resolveSwatch,
  type DefaultColorMode,
  type ProjectColorValue,
  type ProjectColorSwatch,
  type ProjectSeparator,
} from "@/lib/palette";

const STYLE_ID = "room-plugin-project-palette-style";
const DEFAULT_CUSTOM_HEX = "#3b82f6";
type ColorMap = Record<string, ProjectColorValue>;

/** Stored assignments, refreshed on the realtime topic and after a reconnect. Older replies never overwrite newer ones. */
function useColorAssignments() {
  const rpc = useRpc<typeof rpcContract>();
  const [colors, setColors] = useState<ColorMap | null>(null);
  const [error, setError] = useState<string | null>(null);
  const seq = useRef(0);

  const apply = useCallback((next: ColorMap) => {
    seq.current += 1;
    setColors(next);
    setError(null);
  }, []);

  const refresh = useCallback(() => {
    const mine = ++seq.current;
    rpc.call("colors_list").then(
      (res) => {
        if (mine !== seq.current) return;
        setColors(res.colors);
        setError(null);
      },
      (err: unknown) => {
        if (mine === seq.current) setError(err instanceof Error ? err.message : String(err));
      },
    );
  }, [rpc]);

  useEffect(() => {
    refresh();
  }, [refresh]);
  useRealtime("colors-changed", refresh);

  const connection = useRealtimeConnectionState();
  const lastConnection = useRef(connection);
  useEffect(() => {
    if (connection === "connected" && lastConnection.current !== "connected") refresh();
    lastConnection.current = connection;
  }, [connection, refresh]);

  return { rpc, colors, error, apply, refresh };
}

function useColorSettings() {
  const { values } = useSettings();
  const flag = (key: string) => (typeof values?.[key] === "boolean" ? (values[key] as boolean) : true);
  const defaultMode: DefaultColorMode = values?.defaultMode === "auto-unused" ? "auto-unused" : "neutral";
  const projectSeparator: ProjectSeparator =
    values?.projectSeparator === "none" || values?.projectSeparator === "hairline" ? values.projectSeparator : "spacing";
  return {
    showColorDot: flag("showColorDot"),
    colorProjectTitle: flag("colorProjectTitle"),
    colorThreadIcons: flag("colorThreadIcons"),
    showThreadHeaderDot: flag("showThreadHeaderDot"),
    projectSeparator,
    defaultMode,
  };
}

function useVisibleProjects() {
  const sidebar = experimental_useSidebarThreads();
  const projects = sidebar.projects;
  const ids = useMemo(() => projects.map((p) => p.id), [projects]);
  return { projects, ids, status: sidebar.status };
}

const subscribeTheme = (onChange: () => void) => {
  const observer = new MutationObserver(onChange);
  observer.observe(document.documentElement, { attributes: true, attributeFilter: ["class"] });
  return () => observer.disconnect();
};
const isDarkTheme = () => document.documentElement.classList.contains("dark");
function useIsDark() {
  return useSyncExternalStore(subscribeTheme, isDarkTheme, () => false);
}

/** App-wide overlay: renders nothing, keeps one <style> in <head> in sync with the color map. */
function SidebarColorApplier() {
  const { colors } = useColorAssignments();
  const settings = useColorSettings();
  const { ids } = useVisibleProjects();

  const css = useMemo(() => {
    if (!colors) return "";
    return buildSidebarColorCss(resolveEffectiveColors(colors, ids, settings.defaultMode), settings);
  }, [
    colors,
    ids,
    settings.defaultMode,
    settings.showColorDot,
    settings.colorProjectTitle,
    settings.colorThreadIcons,
    settings.projectSeparator,
  ]);

  const styleRef = useRef<HTMLStyleElement | null>(null);
  useEffect(() => {
    document.getElementById(STYLE_ID)?.remove();
    const el = document.createElement("style");
    el.id = STYLE_ID;
    document.head.appendChild(el);
    styleRef.current = el;
    return () => {
      el.remove();
      styleRef.current = null;
    };
  }, []);
  useEffect(() => {
    if (styleRef.current) styleRef.current.textContent = css;
  }, [css]);

  return null;
}

/** Swatch dot, or the same muted neutral dot matching default project titles in the sidebar. */
function ColorDot({ swatch, dark, className }: { swatch: ProjectColorSwatch | null; dark: boolean; className?: string }) {
  if (!swatch) {
    return <span aria-hidden className={cn("inline-block size-2 shrink-0 rounded-full bg-muted-foreground", className)} />;
  }
  const color = dark ? swatch.darkDot : swatch.lightDot;
  return <span aria-hidden className={cn("inline-block size-2 shrink-0 rounded-full", className)} style={{ backgroundColor: color }} />;
}

function SectionTitle({ children, hint }: { children: ReactNode; hint?: ReactNode }) {
  return (
    <div className="mb-2 flex items-baseline justify-between gap-3">
      <h2 className="text-xs font-medium uppercase tracking-wide text-muted-foreground">{children}</h2>
      {hint ? <span className="text-xs text-muted-foreground">{hint}</span> : null}
    </div>
  );
}

function SidebarPreview({
  name,
  swatch,
  dark,
  auto,
  showDot,
}: {
  name: string;
  swatch: ProjectColorSwatch | null;
  dark: boolean;
  auto: boolean;
  showDot: boolean;
}) {
  const text = swatch ? (dark ? swatch.darkText : swatch.lightText) : undefined;
  const icon = swatch ? (dark ? swatch.darkDot : swatch.lightDot) : undefined;
  return (
    <section aria-label="Sidebar preview" className="rounded-lg border border-border bg-card p-3">
      <SectionTitle hint={swatch ? `${swatch.name}${auto ? " (auto)" : ""}` : "Neutral"}>Sidebar preview</SectionTitle>
      <div className="rounded-md bg-muted px-2 py-2 text-sm">
        <div className="flex min-w-0 items-center gap-1.5 px-1 py-1 font-medium text-foreground">
          {showDot ? <ColorDot swatch={swatch} dark={dark} className="size-[7px]" /> : null}
          <span className="min-w-0 truncate" style={{ color: text }}>
            {name}
          </span>
        </div>
        <div className="ml-3 flex items-center gap-2 rounded-md px-2 py-1 text-muted-foreground">
          <span style={{ color: icon }} className={cn("flex", !swatch && "opacity-70")}>
            <Icon name="Laptop" className="size-3.5" />
          </span>
          <span className="truncate text-foreground">Sample thread</span>
        </div>
      </div>
    </section>
  );
}

function ProjectColorPage({ projectId }: { projectId: string }) {
  const { rpc, colors, error, apply } = useColorAssignments();
  const settings = useColorSettings();
  const { projects, ids, status } = useVisibleProjects();
  const navigate = useRoomNavigate();
  const dark = useIsDark();

  const [editingId, setEditingId] = useState(projectId);
  useEffect(() => setEditingId(projectId), [projectId]);
  const [hoverId, setHoverId] = useState<ProjectColorValue | null>(null);
  const [busy, setBusy] = useState(false);

  const stored = useMemo<ColorMap>(() => colors ?? {}, [colors]);
  const effective = useMemo(() => resolveEffectiveColors(stored, ids, settings.defaultMode), [stored, ids, settings.defaultMode]);
  const nameOf = (id: string) => projects.find((p) => p.id === id)?.name ?? id;
  const editingName = nameOf(editingId);
  const editable = isValidProjectId(editingId);
  const explicit = resolveSwatch(stored[editingId]);
  const current = resolveSwatch(effective[editingId]);
  const previewSwatch = resolveSwatch(hoverId) ?? current;
  const previewIsAuto = !hoverId && !explicit && !!current;

  const storedHex = explicit && !isProjectColorId(explicit.id) ? explicit.id : null;
  const [customHex, setCustomHex] = useState<string>(storedHex ?? DEFAULT_CUSTOM_HEX);
  useEffect(() => {
    if (storedHex) setCustomHex(storedHex);
  }, [storedHex, editingId]);
  const customValue = normalizeColorValue(customHex.trim());
  const customHexValue = customValue && !isProjectColorId(customValue) ? customValue : null;
  const customSwatch = resolveSwatch(customHexValue);

  const usedBy = useMemo(() => {
    const map = new Map<string, string[]>();
    for (const [pid, cid] of Object.entries(stored)) {
      if (pid === editingId) continue;
      map.set(cid, [...(map.get(cid) ?? []), pid]);
    }
    return map;
  }, [stored, editingId]);
  const usedPaletteCount = PALETTE.filter((s) => usedBy.has(s.id)).length;

  const run = async (
    label: (assigned?: ProjectColorValue) => string,
    call: () => Promise<{ colors: ColorMap; assigned?: ProjectColorValue }>,
  ) => {
    if (busy) return;
    setBusy(true);
    try {
      const res = await call();
      apply(res.colors);
      toast.success(label(res.assigned));
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Could not update project color");
    } finally {
      setBusy(false);
    }
  };
  const setColor = (pid: string, colorId: ProjectColorValue) =>
    run(() => `${nameOf(pid)} → ${resolveSwatch(colorId)?.name}`, () => rpc.call("colors_set", { projectId: pid, colorId }));
  const assignUnused = (pid: string) =>
    run((a) => `${nameOf(pid)} → ${resolveSwatch(a)?.name ?? "new color"}`, () => rpc.call("colors_assign_unused", { projectId: pid }));
  const reset = (pid: string) => run(() => `${nameOf(pid)} reset to default`, () => rpc.call("colors_clear", { projectId: pid }));

  return (
    <div className="h-full min-h-0 flex-1 overflow-y-auto">
      <div className="mx-auto w-full max-w-2xl space-y-6 px-4 py-5">
        <header className="space-y-1">
          <h1 className="flex min-w-0 items-center gap-2 text-lg font-semibold text-foreground">
            <ColorDot swatch={current} dark={dark} className="size-2.5" />
            <span className="truncate">{editingName}</span>
          </h1>
          <p className="text-sm text-muted-foreground">
            {explicit
              ? `Colored ${explicit.name}.`
              : current
                ? `Auto-colored ${current.name} (default mode). Pick a color to keep it.`
                : "Neutral. Pick a color to tint this project in the sidebar."}
          </p>
          <button
            type="button"
            className="text-xs text-muted-foreground underline-offset-4 hover:text-foreground hover:underline"
            onClick={() => navigate.toProject(editingId)}
          >
            Open project
          </button>
        </header>

        {error ? (
          <p role="alert" className="rounded-md border border-border bg-muted px-3 py-2 text-sm text-destructive">
            Could not load colors: {error}
          </p>
        ) : null}
        {!editable ? (
          <p role="alert" className="rounded-md border border-border bg-muted px-3 py-2 text-sm text-muted-foreground">
            This project's id can't be colored (only letters, digits, - and _ are supported).
          </p>
        ) : null}

        <SidebarPreview name={editingName} swatch={previewSwatch} dark={dark} auto={previewIsAuto} showDot={settings.showColorDot} />

        <div className="flex flex-wrap gap-2">
          <Button variant="outline" size="sm" disabled={busy || !editable || colors === null} onClick={() => assignUnused(editingId)}>
            <Icon name="Zap" />
            Pick unused color
          </Button>
          <Button variant="ghost" size="sm" disabled={busy || !editable || !explicit} onClick={() => reset(editingId)}>
            <Icon name="RotateCcw" />
            Reset to default ({settings.defaultMode === "auto-unused" ? "Auto" : "Neutral"})
          </Button>
        </div>

        <section aria-label="Colors">
          <SectionTitle hint={`${PALETTE.length - usedPaletteCount} of ${PALETTE.length} unused`}>Colors</SectionTitle>
          <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-3 md:grid-cols-4" onMouseLeave={() => setHoverId(null)}>
            {PALETTE.map((swatch) => {
              const selected = explicit?.id === swatch.id;
              const users = usedBy.get(swatch.id);
              return (
                <button
                  key={swatch.id}
                  type="button"
                  aria-pressed={selected}
                  disabled={busy || !editable || colors === null}
                  title={users ? `Used by ${users.map(nameOf).join(", ")}` : `${swatch.name} (unused)`}
                  onMouseEnter={() => setHoverId(swatch.id)}
                  onFocus={() => setHoverId(swatch.id)}
                  onBlur={() => setHoverId(null)}
                  onClick={() => (selected ? undefined : setColor(editingId, swatch.id))}
                  className={cn(
                    "flex min-w-0 cursor-pointer items-center gap-2 rounded-md border bg-card px-2.5 py-1.5 text-left text-sm text-foreground transition-colors hover:bg-muted focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50",
                    selected ? "border-ring" : "border-border",
                  )}
                >
                  <span
                    aria-hidden
                    className="flex size-5 shrink-0 items-center justify-center rounded-full"
                    style={{ backgroundColor: dark ? swatch.darkDot : swatch.lightDot }}
                  >
                    {selected ? <Icon name="Check" className="size-3 text-background" /> : null}
                  </span>
                  <span className="min-w-0 flex-1 truncate">{swatch.name}</span>
                  {users ? (
                    <span className="shrink-0 rounded-full bg-muted px-1.5 py-0.5 text-[10px] leading-none text-muted-foreground">
                      In use
                    </span>
                  ) : null}
                </button>
              );
            })}
          </div>

          <div
            className="mt-3 rounded-md border border-border bg-card p-2.5"
            onMouseEnter={() => setHoverId(customHexValue)}
            onMouseLeave={() => setHoverId(null)}
          >
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-sm font-medium text-foreground">Custom color</span>
              <input
                type="color"
                aria-label="Pick a custom color"
                value={customHexValue ?? DEFAULT_CUSTOM_HEX}
                disabled={busy || !editable || colors === null}
                onChange={(e) => {
                  setCustomHex(e.target.value);
                  setHoverId(normalizeColorValue(e.target.value));
                }}
                className="h-7 w-9 shrink-0 cursor-pointer rounded border border-border bg-transparent p-0.5 disabled:cursor-not-allowed disabled:opacity-50"
              />
              <input
                type="text"
                aria-label="Custom hex color"
                aria-invalid={!customHexValue}
                spellCheck={false}
                maxLength={7}
                placeholder={DEFAULT_CUSTOM_HEX}
                value={customHex}
                disabled={busy || !editable || colors === null}
                onChange={(e) => {
                  setCustomHex(e.target.value);
                  setHoverId(normalizeColorValue(e.target.value.trim()));
                }}
                onFocus={() => setHoverId(customHexValue)}
                onBlur={() => setHoverId(null)}
                onKeyDown={(e) => {
                  if (e.key === "Enter" && customHexValue && customHexValue !== stored[editingId]) setColor(editingId, customHexValue);
                }}
                className={cn(
                  "h-7 w-24 rounded-md border bg-background px-2 font-mono text-xs text-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring disabled:opacity-50",
                  customHexValue ? "border-border" : "border-destructive",
                )}
              />
              <Button
                variant="outline"
                size="sm"
                className="h-7"
                disabled={busy || !editable || colors === null || !customHexValue || customHexValue === stored[editingId]}
                onClick={() => customHexValue && setColor(editingId, customHexValue)}
              >
                Apply
              </Button>
              {customSwatch ? (
                <div className="ml-auto flex items-center gap-1.5" aria-label="Contrast preview">
                  <span
                    className="rounded px-1.5 py-0.5 text-xs font-medium"
                    style={{ backgroundColor: "#f4f4f4", color: customSwatch.lightText }}
                    title={`Light sidebar text ${customSwatch.lightText}`}
                  >
                    Light
                  </span>
                  <span
                    className="rounded px-1.5 py-0.5 text-xs font-medium"
                    style={{ backgroundColor: "#101010", color: customSwatch.darkText }}
                    title={`Dark sidebar text ${customSwatch.darkText}`}
                  >
                    Dark
                  </span>
                </div>
              ) : (
                <span className="ml-auto text-xs text-destructive">Use #rrggbb</span>
              )}
            </div>
          </div>
        </section>

        <section aria-label="All projects">
          <SectionTitle hint={status === "loading" ? "Loading…" : `${projects.length} projects`}>All projects</SectionTitle>
          {status === "error" ? (
            <p className="text-sm text-destructive">Could not load the project list.</p>
          ) : projects.length === 0 ? (
            <p className="text-sm text-muted-foreground">{status === "loading" ? "Loading projects…" : "No projects in the sidebar yet."}</p>
          ) : (
            <ul className="divide-y divide-border overflow-hidden rounded-lg border border-border bg-card">
              {projects.map((p) => {
                const swatch = resolveSwatch(effective[p.id]);
                const isAuto = !stored[p.id] && !!swatch;
                const active = p.id === editingId;
                const canEdit = isValidProjectId(p.id);
                return (
                  <li key={p.id} className={cn("flex items-center gap-2 pr-2", active && "bg-muted")}>
                    <button
                      type="button"
                      disabled={!canEdit}
                      aria-current={active ? "true" : undefined}
                      onClick={() => {
                        setEditingId(p.id);
                        setHoverId(null);
                      }}
                      className="flex min-w-0 flex-1 cursor-pointer items-center gap-2.5 px-3 py-2 text-left text-sm hover:bg-muted focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50"
                    >
                      <ColorDot swatch={swatch} dark={dark} />
                      <span
                        className="min-w-0 flex-1 truncate"
                        style={{ color: swatch ? (dark ? swatch.darkText : swatch.lightText) : undefined }}
                      >
                        {p.name}
                      </span>
                      <span className="shrink-0 text-xs text-muted-foreground">
                        {swatch ? `${swatch.name}${isAuto ? " · auto" : ""}` : "Neutral"}
                      </span>
                    </button>
                    {!stored[p.id] && canEdit ? (
                      <Button
                        variant="ghost"
                        size="sm"
                        className="h-7 shrink-0 px-2 text-muted-foreground"
                        disabled={busy || colors === null}
                        aria-label={`Assign an unused color to ${p.name}`}
                        onClick={() => assignUnused(p.id)}
                      >
                        <Icon name="Zap" />
                        Auto
                      </Button>
                    ) : null}
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      </div>
    </div>
  );
}

/** Quiet project-color dot in the thread header; renders nothing when off or the project is uncolored. */
function ThreadHeaderProjectDot({ projectId }: { projectId: string }) {
  const { colors } = useColorAssignments();
  const settings = useColorSettings();
  const { projects, ids } = useVisibleProjects();
  const dark = useIsDark();

  const swatch = useMemo(() => {
    if (!colors || !isValidProjectId(projectId)) return null;
    return resolveSwatch(resolveEffectiveColors(colors, ids, settings.defaultMode)[projectId]);
  }, [colors, ids, settings.defaultMode, projectId]);

  if (!settings.showThreadHeaderDot || !swatch) return null;
  const projectName = projects.find((p) => p.id === projectId)?.name ?? projectId;
  return (
    <span
      role="img"
      aria-label={`Project color: ${projectName} (${swatch.name})`}
      title={`${projectName} · ${swatch.name}`}
      className="inline-flex size-7 shrink-0 items-center justify-center rounded-md"
    >
      <span className="inline-block size-2 rounded-full" style={{ backgroundColor: dark ? swatch.darkDot : swatch.lightDot }} />
    </span>
  );
}

export default definePluginApp((app) => {
  app.slots.experimental_appOverlay({ id: "sidebar-palette-applier", component: SidebarColorApplier });
  app.slots.experimental_threadHeaderAction({
    id: "project-color-indicator",
    title: "Project color",
    component: ThreadHeaderProjectDot,
  });
  app.slots.experimental_projectAction({
    id: "project-palette",
    title: "Project color",
    icon: "Palette",
    component: ProjectColorPage,
  });
});
