// room-plugin-project-autosort frontend: sidebar-footer controls and a right-click "Pin to top" project page.
// Compiled by `room-cli plugin build`. Uses only the SDK, React and the host's semantic Tailwind classes.
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  definePluginApp,
  experimental_Icon as Icon,
  experimental_useSidebarThreads,
  useRealtime,
  useRealtimeConnectionState,
  useRoomNavigate,
  useRpc,
} from "@cloudroom-dev/plugin-sdk/app";
import type { rpcContract } from "./server";

type Status = {
  active: boolean;
  enabled: boolean;
  paused: boolean;
  pausedReason: "user" | "manual-reorder" | null;
  mode: "running-first" | "last-active" | "last-created";
  pinnedProjectIds: string[];
  heldCount: number;
  autoLiftConflict: boolean;
};

const MODE_LABELS: Record<Status["mode"], string> = {
  "running-first": "Running first",
  "last-active": "Last active",
  "last-created": "Last started",
};

const errorText = (error: unknown) => (error instanceof Error ? error.message : "Request failed").slice(0, 160);

const buttonBase =
  "inline-flex items-center justify-center gap-1.5 rounded-md border border-border px-2.5 py-1.5 text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50";
const primaryButton = `${buttonBase} bg-foreground text-background hover:opacity-90`;
const secondaryButton = `${buttonBase} bg-background text-foreground hover:bg-accent`;
const iconButton =
  "inline-flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50";

/** Server status, refreshed on the realtime topic and after a reconnect; stale replies never overwrite newer ones. */
function useAutosort() {
  const rpc = useRpc<typeof rpcContract>();
  const [status, setStatus] = useState<Status | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [seq] = useState(() => ({ current: 0 }));

  const refresh = useCallback(() => {
    const mine = ++seq.current;
    rpc.call("autosort_status").then(
      (next) => {
        if (mine !== seq.current) return;
        setStatus(next);
        setError(null);
      },
      (err: unknown) => {
        if (mine === seq.current) setError(errorText(err));
      },
    );
  }, [rpc, seq]);

  useEffect(refresh, [refresh]);
  useRealtime("autosort-changed", refresh);

  const connection = useRealtimeConnectionState();
  const [lastConnection, setLastConnection] = useState(connection);
  useEffect(() => {
    if (connection === "connected" && lastConnection !== "connected") refresh();
    if (connection !== lastConnection) setLastConnection(connection);
  }, [connection, lastConnection, refresh]);

  /** Run one action at a time; the realtime publish refreshes status, and we refresh too in case it is missed. */
  const act = useCallback(
    async (key: string, fn: () => Promise<unknown>) => {
      setBusy(key);
      try {
        await fn();
        setError(null);
      } catch (err) {
        setError(errorText(err));
      } finally {
        setBusy(null);
        refresh();
      }
    },
    [refresh],
  );

  const actions = useMemo(
    () => ({
      sortNow: () => act("sort", () => rpc.call("autosort_run")),
      pause: () => act("pause", () => rpc.call("autosort_pause")),
      resume: () => act("resume", () => rpc.call("autosort_resume")),
      pin: (projectId: string) => act(`pin:${projectId}`, () => rpc.call("autosort_pin", { projectId })),
      unpin: (projectId: string) => act(`pin:${projectId}`, () => rpc.call("autosort_unpin", { projectId })),
    }),
    [act, rpc],
  );

  return { status, error, busy, actions };
}

function useProjectNames() {
  const sidebar = experimental_useSidebarThreads();
  return useMemo(() => {
    const names = new Map<string, string>();
    for (const p of sidebar.projects) names.set(p.id, p.name);
    return { projects: sidebar.projects, names, loading: sidebar.status === "loading" };
  }, [sidebar.projects, sidebar.status]);
}

function StatusBadge({ status }: { status: Status }) {
  const label = status.active
    ? "Active"
    : !status.enabled
      ? "Off in settings"
      : status.pausedReason === "manual-reorder"
        ? "Paused · manual drag"
        : "Paused";
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-full border border-border px-2 py-0.5 text-xs font-medium ${
        status.active ? "bg-accent text-foreground" : "bg-muted text-muted-foreground"
      }`}
    >
      <span className={`size-1.5 rounded-full ${status.active ? "bg-foreground" : "bg-muted-foreground"}`} aria-hidden />
      {label}
    </span>
  );
}

function AutosortFooterPopover() {
  const { status, error, busy, actions } = useAutosort();
  const { names } = useProjectNames();

  return (
    <div className="w-full space-y-3 bg-card p-3 text-foreground">
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2">
          <Icon name="Sort" fallback="ArrowUpDown" className="size-4 shrink-0 text-muted-foreground" aria-hidden />
          <span className="truncate text-sm font-semibold">Project Autosort</span>
        </div>
        {status ? <StatusBadge status={status} /> : null}
      </div>

      {!status && !error ? <p className="text-xs text-muted-foreground">Loading…</p> : null}

      {status ? (
        <>
          <p className="text-xs text-muted-foreground">
            Mode: <span className="text-foreground">{MODE_LABELS[status.mode]}</span>
            {status.heldCount > 0 ? <> · {status.heldCount} cooling down</> : null}
          </p>

          {status.autoLiftConflict ? (
            <p className="rounded-md border border-border bg-muted px-2 py-1.5 text-xs text-muted-foreground">
              Cloudroom&apos;s &ldquo;Auto-lift active projects&rdquo; (Settings → Appearance) is also on. Turn it off so it doesn&apos;t compete with Project Autosort.
            </p>
          ) : null}

          {status.pausedReason === "manual-reorder" ? (
            <p className="rounded-md border border-border bg-muted px-2 py-1.5 text-xs text-muted-foreground">
              You dragged projects into your own order, so sorting paused. Resume to sort again.
            </p>
          ) : null}

          <div className="flex gap-2">
            <button type="button" className={`${primaryButton} flex-1`} disabled={busy !== null} onClick={actions.sortNow}>
              <Icon name="RefreshCw" fallback="Sort" className="size-3.5" aria-hidden />
              {busy === "sort" ? "Sorting…" : "Sort now"}
            </button>
            {status.paused ? (
              <button type="button" className={`${secondaryButton} flex-1`} disabled={busy !== null} onClick={actions.resume}>
                <Icon name="Play" className="size-3.5" aria-hidden />
                {busy === "resume" ? "Resuming…" : "Resume"}
              </button>
            ) : (
              <button type="button" className={`${secondaryButton} flex-1`} disabled={busy !== null} onClick={actions.pause}>
                <Icon name="Pause" className="size-3.5" aria-hidden />
                {busy === "pause" ? "Pausing…" : "Pause"}
              </button>
            )}
          </div>

          {status.pinnedProjectIds.length > 0 ? (
            <div className="space-y-1">
              <p className="text-xs font-medium text-muted-foreground">Pinned to top</p>
              <ul className="space-y-0.5">
                {status.pinnedProjectIds.map((id) => (
                  <li key={id} className="flex items-center gap-2 rounded-md px-1.5 py-1 hover:bg-accent">
                    <Icon name="Pin" className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
                    <span className="min-w-0 flex-1 truncate text-xs">{names.get(id) ?? id}</span>
                    <button
                      type="button"
                      className={iconButton}
                      disabled={busy !== null}
                      onClick={() => actions.unpin(id)}
                      aria-label={`Unpin ${names.get(id) ?? id}`}
                      title="Unpin"
                    >
                      <Icon name="X" className="size-3.5" aria-hidden />
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
        </>
      ) : null}

      {error ? <p className="text-xs text-destructive">{error}</p> : null}
    </div>
  );
}

function AutosortPinPage({ projectId }: { projectId: string }) {
  const navigate = useRoomNavigate();
  const { status, error, busy, actions } = useAutosort();
  const { projects, names, loading } = useProjectNames();
  const pinned = useMemo(() => new Set(status?.pinnedProjectIds ?? []), [status]);
  const name = names.get(projectId) ?? (loading ? "…" : projectId);
  const isPinned = pinned.has(projectId);

  return (
    <div className="min-h-full bg-background text-foreground">
      <div className="mx-auto w-full max-w-xl space-y-5 px-4 py-5">
        <button
          type="button"
          className="inline-flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground"
          onClick={() => navigate.toProject(projectId)}
        >
          <Icon name="ArrowLeft" className="size-3.5" aria-hidden />
          Back to project
        </button>

        <section className="space-y-4 rounded-lg border border-border bg-card p-4">
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0 space-y-1">
              <h1 className="truncate text-base font-semibold">{name}</h1>
              <p className="text-xs text-muted-foreground">
                {status ? (isPinned ? "Pinned to the top of the sidebar." : "Sorted by thread activity.") : "Loading…"}
              </p>
            </div>
            {status ? <StatusBadge status={status} /> : null}
          </div>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              className={primaryButton}
              disabled={!status || busy !== null}
              onClick={() => (isPinned ? actions.unpin(projectId) : actions.pin(projectId))}
            >
              <Icon name={isPinned ? "PinOff" : "Pin"} fallback="Pin" className="size-3.5" aria-hidden />
              {isPinned ? "Unpin from top" : "Pin to top"}
            </button>
            <button type="button" className={secondaryButton} disabled={busy !== null} onClick={actions.sortNow}>
              <Icon name="RefreshCw" fallback="Sort" className="size-3.5" aria-hidden />
              {busy === "sort" ? "Sorting…" : "Sort sidebar now"}
            </button>
          </div>
          {status?.paused ? (
            <p className="text-xs text-muted-foreground">
              Autosort is paused, so pins apply on the next sort. Use Sort sidebar now to apply them.
            </p>
          ) : null}
          {error ? <p className="text-xs text-destructive">{error}</p> : null}
        </section>

        <section className="space-y-2">
          <h2 className="text-xs font-medium text-muted-foreground">All projects</h2>
          <ul className="divide-y divide-border overflow-hidden rounded-lg border border-border bg-card">
            {projects.map((p) => {
              const on = pinned.has(p.id);
              return (
                <li key={p.id} className={`flex items-center gap-2 px-3 py-2 ${p.id === projectId ? "bg-muted" : ""}`}>
                  <Icon
                    name="Pin"
                    className={`size-3.5 shrink-0 ${on ? "text-foreground" : "text-muted-foreground opacity-40"}`}
                    aria-hidden
                  />
                  <span className="min-w-0 flex-1 truncate text-sm">{p.name}</span>
                  <button
                    type="button"
                    className={on ? secondaryButton : `${buttonBase} bg-background text-muted-foreground hover:bg-accent hover:text-foreground`}
                    disabled={!status || busy !== null}
                    aria-pressed={on}
                    onClick={() => (on ? actions.unpin(p.id) : actions.pin(p.id))}
                  >
                    {busy === `pin:${p.id}` ? "…" : on ? "Unpin" : "Pin"}
                  </button>
                </li>
              );
            })}
            {projects.length === 0 ? (
              <li className="px-3 py-2 text-xs text-muted-foreground">{loading ? "Loading projects…" : "No projects."}</li>
            ) : null}
          </ul>
        </section>
      </div>
    </div>
  );
}

export default definePluginApp((app) => {
  app.experimental_sidebarFooter.register({
    kind: "disclosure",
    id: "autosort-controls",
    label: "Project Autosort",
    icon: "Sort",
    component: AutosortFooterPopover,
  });
  app.slots.experimental_projectAction({
    id: "autosort-pin",
    title: "Pin to top (Autosort)",
    icon: "Pin",
    component: AutosortPinPage,
  });
});
