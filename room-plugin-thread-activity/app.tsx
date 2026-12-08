import { useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import {
  definePluginApp, experimental_ProviderIcon as ProviderIcon, experimental_useProviders,
  useRealtime, useRealtimeConnectionState, useRoomNavigate, useRpc, useSdk, useSettings,
  type PluginThreadHeaderActionProps, type PluginThreadPanelProps,
} from "@cloudroom-dev/plugin-sdk/app";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Icon, type BuiltinIconName } from "@/components/ui/icon";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/utils";
import {
  formatCrewStatus, formatDuration, formatElapsed, formatModel, formatProvider, formatRelativeTime, formatThreadStatus,
  formatTrigger, isActiveCrewRun, isActiveLoop, isLiveSubagent, isRunning, isScheduledSoon, mapCrewProviderToCloudroomId,
  parseAutoOpenMode, redactIds, rememberAutoOpenedThread, shouldAutoOpenPanel, timestampMs,
} from "./lib/format";
import type { ExternalWorkerRun } from "./lib/crew";
import type { Activity, ActivityScope, Loop, Subagent, rpcContract } from "./server";

const TITLE = "Subagents & Loops";
const CHANGED_TOPIC = "activity-changed";
const AUTO_OPENED_KEY = "room-plugin-thread-activity:auto-opened";
// Kept outside cn(): tailwind-merge drops `focus-visible:outline` when `focus-visible:outline-2` follows it.
const FOCUS_RING = "focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring";
// A dark edge in light mode keeps lime marks visible on the light canvas; it matches the canvas in dark mode.
const LIME_EDGE = "ring-1 ring-primary-foreground/50";

function useActivity(threadId: string, scope: ActivityScope, includeArchivedChildren = false, includePreviews = true) {
  const rpc = useRpc<typeof rpcContract>();
  const options = useRef({ rpc, scope, includeArchivedChildren, includePreviews });
  const requestId = useRef(0);
  const mounted = useRef(false);
  const [snapshot, setSnapshot] = useState<{ scope: ActivityScope; includesArchived: boolean; data: Activity } | null>(null);
  const [failedScope, setFailedScope] = useState<ActivityScope | null>(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => { options.current.rpc = rpc; }, [rpc]);

  const refresh = useCallback(async () => {
    if (!mounted.current) return;
    const request = ++requestId.current;
    const { rpc: client, scope, includeArchivedChildren: includesArchived, includePreviews } = options.current;
    setLoading(true);
    try {
      const data = await client.call("activity_get", { threadId, scope, includeArchivedChildren: includesArchived, includePreviews });
      if (request !== requestId.current) return;
      setSnapshot({ scope, includesArchived, data });
      setFailedScope(null);
    } catch {
      if (request !== requestId.current) return;
      setSnapshot(null);
      setFailedScope(scope);
    } finally {
      if (request === requestId.current) setLoading(false);
    }
  }, [threadId]);

  useEffect(() => {
    mounted.current = true;
    Object.assign(options.current, { scope, includeArchivedChildren, includePreviews });
    setFailedScope(null);
    void refresh();
    return () => {
      mounted.current = false;
      requestId.current += 1;
    };
  }, [scope, includeArchivedChildren, includePreviews, refresh]);

  useRealtime(CHANGED_TOPIC, refresh);
  const connection = useRealtimeConnectionState();
  const previousConnection = useRef(connection);
  useEffect(() => {
    if (connection === "connected" && previousConnection.current === "reconnecting") void refresh();
    previousConnection.current = connection;
  }, [connection, refresh]);

  const data = snapshot?.scope === scope ? snapshot.data : null;
  const awaitingArchived = includeArchivedChildren && snapshot?.includesArchived !== true;
  const shouldPoll = data?.subagents.some(isLiveSubagent) ||
    data?.crewRuns.some(isActiveCrewRun) ||
    data?.loops.some((loop) => loop.lastRunStatus === "running" || isScheduledSoon(loop));
  useEffect(() => {
    if (shouldPoll) {
      const interval = setInterval(() => void refresh(), 15_000);
      return () => clearInterval(interval);
    }
    const now = Date.now();
    const upcoming = data?.loops.reduce((earliest, loop) =>
      loop.enabled && loop.nextRunAt !== null && loop.nextRunAt > now
        ? Math.min(earliest, loop.nextRunAt) : earliest, Infinity) ?? Infinity;
    const untilWindow = upcoming - now - 5 * 60_000;
    if (untilWindow <= 0 || untilWindow > 2_147_483_647) return;
    const timer = setTimeout(() => void refresh(), untilWindow);
    return () => clearTimeout(timer);
  }, [data, refresh, shouldPoll]);

  return {
    rpc, data, external: snapshot?.data.externalConfig, awaitingArchived, failed: failedScope === scope, loading, refresh,
  };
}

function useLiveNow(hasLiveItems: boolean): number {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!hasLiveItems) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1_000);
    return () => clearInterval(timer);
  }, [hasLiveItems]);
  return now;
}

type ActivityClient = ReturnType<typeof useActivity>["rpc"];
type CardActions = { rpc: ActivityClient; refresh: () => Promise<void> };
type ProviderInfo = ReturnType<typeof experimental_useProviders>["providers"][number];
type CardMetadata = { providers: ReadonlyMap<string, ProviderInfo>; history?: boolean };

function useCardAction(refresh: CardActions["refresh"]) {
  const pending = useRef(false);
  const [busy, setBusy] = useState(false);

  async function act(request: () => Promise<unknown>, success: string, failure: string) {
    if (pending.current) return;
    pending.current = true;
    setBusy(true);
    try {
      await request();
      toast.success(success);
      await refresh();
    } catch {
      toast.error(failure);
    } finally {
      pending.current = false;
      setBusy(false);
    }
  }

  return { act, busy };
}

type StatusTone = "live" | "wait" | "failed" | "partial";

function statusTone(status: string): StatusTone | undefined {
  if (["Needs input", "Pending", "Queued"].includes(status)) return "wait";
  if (["Running", "Starting", "Stopping", "Active"].includes(status)) return "live";
  if (status === "Partial") return "partial";
  if (["Failed", "Lost", "Timeout", "Timed out", "Blocked"].includes(status)) return "failed";
  return undefined;
}

function LiveDot({ input = false }: { input?: boolean }) {
  return <span aria-hidden="true" className={cn(
    "size-1.5 shrink-0 rounded-full motion-safe:animate-pulse", input ? "bg-amber-500" : `bg-primary ${LIME_EDGE}`,
  )} />;
}

function Status({ label, tone }: { label: string; tone?: StatusTone }) {
  if (!tone) return <span className="shrink-0 text-[11px] text-muted-foreground">{label}</span>;
  return (
    <span className={cn(
      "inline-flex shrink-0 items-center gap-1.5 rounded-full border px-2 py-0.5 text-[11px] font-medium leading-tight",
      tone === "live" && "border-border bg-background text-foreground",
      (tone === "wait" || tone === "partial") && "border-amber-500/50 bg-background text-foreground",
      tone === "failed" && "border-destructive/60 bg-background text-foreground",
    )}>
      {(tone === "live" || tone === "wait") && <LiveDot input={tone === "wait"} />}
      {tone === "partial" && <span aria-hidden="true" className="size-1.5 shrink-0 rounded-full bg-amber-500" />}
      {tone === "failed" && <span aria-hidden="true" className="size-1.5 shrink-0 rounded-full bg-destructive" />}
      {label}
    </span>
  );
}

function MutedPill({ label: rawLabel }: { label?: string | null }) {
  if (!rawLabel?.trim()) return null;
  const label = redactIds(rawLabel);
  return <span title={label}
    className="max-w-28 truncate rounded-full bg-muted px-1.5 py-0.5 text-[11px] text-muted-foreground">{label}</span>;
}

function FleetStrip({ fleet, all }: { fleet: Activity["fleet"]; all: boolean }) {
  const { needsInputCount, runningCount, activeLoopsCount, activeProjectCount } = fleet;
  if (!needsInputCount && !runningCount && !activeLoopsCount) return null;
  return (
    <div role="group" aria-label="Fleet summary" className="flex flex-wrap items-center gap-1">
      {needsInputCount > 0 && <Status label={`${needsInputCount} Needs input`} tone="wait" />}
      {runningCount > 0 && <Status label={`${runningCount} Running`} tone="live" />}
      {activeLoopsCount > 0 && <MutedPill label={`${activeLoopsCount} ${activeLoopsCount === 1 ? "Loop" : "Loops"}`} />}
      {all && activeProjectCount > 0 && <MutedPill label={`${activeProjectCount} ${activeProjectCount === 1 ? "Project" : "Projects"}`} />}
    </div>
  );
}

type Category = "subagent" | "worker" | "loop";

const CATEGORY_ICON: Record<Category, BuiltinIconName> = { subagent: "Bot", worker: "Workflow", loop: "Repeat" };

function CardFrame({ children, history, category, input }: {
  children: ReactNode; history?: boolean; category: Category; input?: boolean;
}) {
  if (history) return <div className="space-y-2">{children}</div>;
  return (
    <li className={cn("flex gap-2.5 rounded-[10px] border bg-card p-3 shadow-sm",
      input ? "border-amber-500/50" : "border-border")}>
      <span aria-hidden="true" className="mt-0.5 grid size-7 shrink-0 place-items-center rounded-lg border border-border bg-muted/60 text-foreground">
        <Icon name={CATEGORY_ICON[category]} className="size-4" />
      </span>
      <div className="min-w-0 flex-1 space-y-1.5">{children}</div>
    </li>
  );
}

function ProviderBadge({ providerId, model, providers }: {
  providerId: string; model?: string | null; providers: CardMetadata["providers"];
}) {
  const provider = providers.get(providerId);
  return (
    <span className="inline-flex min-w-0 items-center gap-1 text-xs text-muted-foreground">
      <ProviderIcon providerKind="agent" provider={provider ?? { id: providerId }}
        className="size-3.5 shrink-0" />
      <span className="min-w-0 break-words">
        {redactIds(model ? formatModel(model) : formatProvider(providerId) || "Unknown provider")}
      </span>
    </span>
  );
}

function RelativeTime({ value }: { value: string | number | null | undefined }) {
  const ms = timestampMs(value);
  if (ms === null) return null;
  const date = new Date(ms);
  return <time dateTime={date.toISOString()} title={date.toLocaleString()}>{formatRelativeTime(ms)}</time>;
}

function ActionButton({ icon, children, ...props }: Pick<
  React.ComponentProps<typeof Button>, "onClick" | "disabled" | "aria-expanded" | "aria-controls"
> & { icon: BuiltinIconName; children: ReactNode }) {
  return (
    <Button type="button" variant="ghost" size="sm" className="h-7 gap-1.5 px-2 text-xs pointer-coarse:h-10"
      {...props}>
      <Icon name={icon} className="size-3.5" />
      {children}
    </Button>
  );
}

function subagentTitle(child: Subagent, workspace: boolean): string {
  return redactIds(child.title?.trim() || child.titleFallback?.trim() || (workspace ? "Untitled thread" : "Untitled subagent"));
}

function SubagentCard({ child, rpc, refresh, providers, history, workspace, now }: CardActions & CardMetadata & {
  child: Subagent; workspace: boolean; now?: number;
}) {
  const navigate = useRoomNavigate();
  const sdk = useSdk();
  const { act, busy } = useCardAction(refresh);
  const [showMessage, setShowMessage] = useState(false);
  const [message, setMessage] = useState("");
  const [historyPreview, setHistoryPreview] = useState<{ at: number; text: string | null } | null>(null);
  const messageId = useId();
  const running = isRunning(child.status);
  const archived = child.archivedAt !== null;
  const title = subagentTitle(child, workspace);
  const label = workspace ? "thread" : "subagent";
  const duration = running && now !== undefined ? formatElapsed(child.updatedAt, now) : null;
  const openSplit = () => navigate.toThread(child.id, { split: true });
  const input = { threadId: child.id };
  const status = formatThreadStatus(child.status, child.hasPendingInteraction);
  const preview = history && historyPreview?.at === child.updatedAt ? historyPreview.text : child.preview;

  useEffect(() => {
    if (!history || workspace) return;
    const controller = new AbortController();
    void sdk.threads.output({ threadId: child.id, signal: controller.signal }).then(({ partialOutput, output }) => {
      if (!controller.signal.aborted) {
        const text = (partialOutput?.trim() || output?.trim())?.slice(0, 1_000).trimEnd() || null;
        setHistoryPreview({ at: child.updatedAt, text });
      }
    }).catch(() => {});
    return () => controller.abort();
  }, [sdk, child.id, child.updatedAt, history, workspace]);

  return (
    <CardFrame history={history} category="subagent" input={child.hasPendingInteraction}>
      {!history && <div className="flex items-start gap-2">
        <button type="button" onClick={openSplit} title={`Open ${label} in a split pane`}
          className="min-w-0 flex-1 rounded-sm text-left text-[13px] font-semibold leading-snug break-words hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring">
          {title}
        </button>
        <Status label={status} tone={statusTone(status)} />
      </div>}
      <div className="flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground">
        <ProviderBadge providerId={child.providerId} model={child.model} providers={providers} />
        {!history && <MutedPill label={child.projectName} />}
        {duration && <span className="tabular-nums">{duration}</span>}
        {child.visibility === "hidden" && <span>· Hidden</span>}
      </div>
      {preview && <p className={cn("break-words text-xs leading-relaxed text-muted-foreground",
        history ? "whitespace-pre-wrap" : "line-clamp-2")}>
        {redactIds(preview)}
      </p>}
      <div className="-mx-2 flex flex-wrap items-center gap-0.5">
        <ActionButton icon="Columns2" onClick={openSplit}>{history ? "Open split" : "Split"}</ActionButton>
        <ActionButton icon="ArrowUpRight" onClick={() => navigate.toThread(child.id)}>Open</ActionButton>
        {!archived && (
          <ActionButton icon="MessageSquare" aria-expanded={showMessage} aria-controls={showMessage ? messageId : undefined}
            disabled={busy} onClick={() => setShowMessage(!showMessage)}>Message</ActionButton>
        )}
        {!archived && running && (
          <ActionButton icon="CircleX" disabled={busy} onClick={() =>
            void act(() => rpc.call("subagent_stop", input), "Stop requested", `Couldn’t stop the ${label}.`)}>
            Stop
          </ActionButton>
        )}
        {!archived && (child.status === "idle" || child.status === "error") && !child.hasPendingInteraction && (
          <ActionButton icon="Archive" disabled={busy} onClick={() =>
            void act(() => rpc.call("subagent_archive", input), "Thread archived", `Couldn’t archive the ${label}.`)}>
            Archive
          </ActionButton>
        )}
        {archived && (
          <ActionButton icon="ArchiveRestore" disabled={busy} onClick={() =>
            void act(() => rpc.call("subagent_unarchive", input), "Thread restored", `Couldn’t restore the ${label}.`)}>
            Restore
          </ActionButton>
        )}
      </div>
      {!archived && showMessage && (
        <form id={messageId} className="flex items-center gap-1.5" onSubmit={(event) => {
          event.preventDefault();
          if (!message.trim()) return;
          void act(async () => {
            await rpc.call("subagent_send", { ...input, text: message });
            setMessage("");
            setShowMessage(false);
          }, `Sent to ${label}`, "Couldn’t send the message.");
        }}>
          <Input type="text" aria-label={`Message to ${label}`} placeholder="Message…" value={message}
            autoFocus maxLength={4000} disabled={busy} onChange={(event) => setMessage(event.target.value)}
            className="h-7 min-w-0 px-2 text-xs" />
          <Button type="submit" variant="secondary" size="sm" className="h-7 px-2 text-xs"
            disabled={busy || !message.trim()}>Send</Button>
        </form>
      )}
    </CardFrame>
  );
}

function WorkerCard({ run, providers, history, now, openArtifact }: CardMetadata & {
  run: ExternalWorkerRun; now?: number; openArtifact: (path: string) => Promise<void>;
}) {
  const active = isActiveCrewRun(run);
  const status = formatCrewStatus(run.state, run.outcome);
  const duration = active && now !== undefined ? formatElapsed(run.startedAt ?? run.updatedAt, now) : formatDuration(run.durationMs);
  const { reportPath, diffPath } = run;

  return (
    <CardFrame history={history} category="worker">
      {!history && <div className="flex items-start justify-between gap-2">
        <h4 className="min-w-0 break-words text-[13px] font-semibold leading-snug">{redactIds(run.title)}</h4>
        <Status label={status} tone={statusTone(status)} />
      </div>}
      <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted-foreground">
        {run.name && <span>{redactIds(run.name)}</span>}
        {!history && <MutedPill label={run.projectName} />}
        {run.provider ? (
          <ProviderBadge providerId={mapCrewProviderToCloudroomId(run.provider)} model={run.model} providers={providers} />
        ) : run.model && <span>{redactIds(formatModel(run.model))}</span>}
        {duration && !history && <span className="tabular-nums">{duration}</span>}
        {history && run.effort && <span>{redactIds(run.effort)}</span>}
        {history && run.usage?.input != null && <span>{run.usage.input.toLocaleString()} input tokens</span>}
        {history && run.usage?.output != null && <span>{run.usage.output.toLocaleString()} output tokens</span>}
      </div>
      {run.summary && <p className={cn("break-words text-xs leading-relaxed text-muted-foreground",
        !history && "line-clamp-2")}>{redactIds(run.summary)}</p>}
      {(reportPath || diffPath) && (
        <div className="-mx-2 flex flex-wrap items-center gap-0.5">
          {reportPath && <ActionButton icon="FileText" onClick={() => void openArtifact(reportPath)}>Report</ActionButton>}
          {diffPath && <ActionButton icon="FileDiff" onClick={() => void openArtifact(diffPath)}>Diff</ActionButton>}
        </div>
      )}
    </CardFrame>
  );
}

function loopStatus(loop: Loop) {
  if (loop.lastRunStatus === "running") return "Running";
  if (loop.lastRunStatus === "failed") return "Failed";
  if (loop.isCompletedOneShot) return "Completed";
  if (!loop.enabled) return "Paused";
  if (loop.runCount === 0) return "Pending";
  return "Active";
}

function LoopCard({ loop, threadId, rpc, refresh, providers, history }: CardActions & CardMetadata & {
  loop: Loop; threadId: string;
}) {
  const navigate = useRoomNavigate();
  const { act, busy } = useCardAction(refresh);
  const status = loopStatus(loop);
  const { mode, providerId, model } = loop.execution;
  const input = { projectId: loop.projectId, automationId: loop.id };
  const lastRun = loop.lastRunThreadId === threadId ? null : loop.lastRunThreadId;

  return (
    <CardFrame history={history} category="loop">
      {!history && <div className="flex items-start justify-between gap-2">
        <h4 className="min-w-0 break-words text-[13px] font-semibold leading-snug">{redactIds(loop.name)}</h4>
        <Status label={status} tone={statusTone(status)} />
      </div>}
      <div className="flex items-start gap-1.5 text-xs leading-relaxed text-muted-foreground">
        <Icon name="Clock" className="mt-0.5 size-3.5 shrink-0" />
        <span className="min-w-0 break-words">
          {redactIds(formatTrigger(loop.trigger))}
          {loop.enabled && timestampMs(loop.nextRunAt) !== null && <> · <RelativeTime value={loop.nextRunAt} /></>}
        </span>
      </div>
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
        {mode === "agent" && providerId ? <ProviderBadge providerId={providerId} model={model} providers={providers} />
          : <span>{mode === "script" ? "Script" : model ? redactIds(formatModel(model)) : "Agent"}</span>}
        <span>{loop.runCount} {loop.runCount === 1 ? "run" : "runs"}</span>
        {!history && <MutedPill label={loop.projectName} />}
        {timestampMs(loop.lastRunAt) !== null && <span>Last run <RelativeTime value={loop.lastRunAt} /></span>}
      </div>
      {loop.lastError?.trim() && (
        <p className="whitespace-pre-wrap break-words rounded-md border border-destructive/30 bg-destructive/10 px-2.5 py-1.5 text-xs text-destructive">
          {redactIds(loop.lastError)}
        </p>
      )}
      {(!loop.isCompletedOneShot || lastRun) && (
        <div className="-mx-2 flex flex-wrap items-center gap-0.5">
          {!loop.isCompletedOneShot && <>
            <ActionButton icon="Play" disabled={busy} onClick={() =>
              void act(() => rpc.call("loop_run", input), "Loop run requested", "Couldn’t start the loop.")}>
              Run now
            </ActionButton>
            {loop.enabled ? (
              <ActionButton icon="Pause" disabled={busy} onClick={() =>
                void act(() => rpc.call("loop_pause", input), "Loop paused", "Couldn’t pause the loop.")}>
                Pause
              </ActionButton>
            ) : (
              <ActionButton icon="Play" disabled={busy} onClick={() =>
                void act(() => rpc.call("loop_resume", input), "Loop resumed", "Couldn’t resume the loop.")}>
                Resume
              </ActionButton>
            )}
          </>}
          {lastRun && <ActionButton icon="Columns2"
            onClick={() => navigate.toThread(lastRun, { split: true })}>Last run</ActionButton>}
        </div>
      )}
    </CardFrame>
  );
}

function FilterTab({ view, label, count, pressed, onClick, truncate }: {
  view: View; label: string; count?: number | null; pressed: boolean; onClick: () => void; truncate?: boolean;
}) {
  return (
    <button type="button" aria-pressed={pressed} onClick={onClick}
      className={FOCUS_RING + " " + cn("inline-flex h-7 min-w-0 items-center gap-1.5 rounded-full border px-2.5 text-xs transition-colors pointer-coarse:h-9 pointer-coarse:px-3",
        pressed ? "border-primary bg-primary font-semibold text-primary-foreground shadow-xs"
          : "border-transparent font-medium text-muted-foreground hover:bg-muted hover:text-foreground")}>
      <span className={truncate ? "max-w-[9rem] truncate" : "whitespace-nowrap"} title={truncate ? label : undefined}>{label}</span>
      {view !== "all" && count != null && (
        <span className={cn("shrink-0 tabular-nums text-[11px]", pressed ? "opacity-80" : "text-muted-foreground")}>{count}</span>
      )}
    </button>
  );
}

function ScopeTab({ children, pressed, onClick }: { children: ReactNode; pressed: boolean; onClick: () => void }) {
  return (
    <button type="button" aria-pressed={pressed} onClick={onClick}
      className={FOCUS_RING + " " + cn("relative -mb-px inline-flex h-9 shrink-0 items-center whitespace-nowrap px-2 text-xs transition-colors pointer-coarse:h-11",
        pressed ? "font-semibold text-foreground" : "font-medium text-muted-foreground hover:text-foreground")}>
      {children}
      {pressed && <span aria-hidden="true" className={"absolute inset-x-1.5 bottom-0 h-0.5 rounded-full bg-primary " + LIME_EDGE} />}
    </button>
  );
}

function ArchivedToggle({ pressed, onClick }: { pressed: boolean; onClick: () => void }) {
  return (
    <button type="button" aria-pressed={pressed} onClick={onClick}
      className={FOCUS_RING + " " + cn("inline-flex h-7 shrink-0 items-center gap-1 rounded-md border px-2 text-xs transition-colors pointer-coarse:h-10",
        pressed ? "border-foreground bg-foreground font-semibold text-background"
          : "border-transparent font-medium text-muted-foreground hover:bg-muted hover:text-foreground")}>
      {pressed && <Icon name="Check" className="size-3.5" />}
      Archived
    </button>
  );
}

type View = "all" | "subagents" | "workers" | "loops";

type HistoryItem = {
  key: string;
  title: string; category: Category; providerId?: string | null; status: string; byline?: string | null;
  projectName?: string | null; at: string | number | null; children: ReactNode;
};

function HistoryRow({ title, category, providerId, providers, status, byline, projectName, at, children, expanded, onToggle }:
  Omit<HistoryItem, "key"> & Pick<CardMetadata, "providers"> & { expanded: boolean; onToggle: () => void }) {
  const detailsId = useId();
  return (
    <li className={cn("rounded-lg border transition-colors",
      expanded ? "border-border bg-card shadow-sm" : "border-transparent hover:bg-background/80")}>
      <button type="button" aria-expanded={expanded} aria-controls={expanded ? detailsId : undefined}
        onClick={onToggle} title={title}
        className="flex w-full items-start gap-2.5 rounded-lg px-2 py-2 text-left transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring">
        <span aria-hidden="true" className="mt-0.5 grid size-6 shrink-0 place-items-center rounded-md border border-border bg-background text-foreground">
          {providerId ? <ProviderIcon providerKind="agent" provider={providers.get(providerId) ?? { id: providerId }}
            className="size-3.5 shrink-0" />
            : <Icon name={CATEGORY_ICON[category]} className="size-3.5 shrink-0" />}
        </span>
        <span className="min-w-0 flex-1">
          <span className="flex items-start justify-between gap-2">
            <span className="min-w-0 flex-1 line-clamp-2 break-words text-xs font-medium leading-snug text-foreground">{title}</span>
            <span className="shrink-0 text-[11px] tabular-nums text-muted-foreground"><RelativeTime value={at} /></span>
          </span>
          <span className="mt-0.5 flex flex-wrap items-center gap-1 text-[11px] text-muted-foreground">
            <Status label={status} tone={statusTone(status)} />
            <MutedPill label={projectName} />
            {byline && <span className="min-w-0 max-w-full truncate">· {byline}</span>}
          </span>
        </span>
        <Icon name="ChevronRight" className={cn("mt-1 size-3 shrink-0 text-muted-foreground transition-transform",
          expanded && "rotate-90")} />
      </button>
      {expanded && <div id={detailsId} className="border-t border-border/70 px-3 py-2.5">{children}</div>}
    </li>
  );
}

function SectionHeader({ icon, title, badgeClass, children }: {
  icon: BuiltinIconName; title: string; badgeClass: string; children: ReactNode;
}) {
  return (
    <div className="flex items-center gap-2">
      <span aria-hidden="true" className={cn("grid size-6 shrink-0 place-items-center rounded-md", badgeClass)}>
        <Icon name={icon} className="size-3.5" />
      </span>
      <h3 className="text-[13px] font-semibold tracking-tight text-foreground">{title}</h3>
      {children}
    </div>
  );
}

function ActivityPanelContent({ threadId }: { threadId: string }) {
  const [selected, setSelected] = useState<View>("all");
  const [scope, setScope] = useState<ActivityScope>("thread");
  const [showArchived, setShowArchived] = useState(false);
  const [showAllHistory, setShowAllHistory] = useState(false);
  const [overrides, setOverrides] = useState<Record<string, boolean>>({});
  const configuredCount = useSettings().values?.expandedHistoryCount;
  const expandedHistoryCount = typeof configuredCount === "number" && Number.isFinite(configuredCount)
    ? Math.min(10, Math.max(0, Math.trunc(configuredCount))) : 3;
  const historyLimit = Math.max(8, expandedHistoryCount + 3);
  const { rpc, data, external, awaitingArchived, failed, loading, refresh } = useActivity(threadId, scope, showArchived);
  const { providers } = experimental_useProviders();
  const providerMap = useMemo(() => new Map(providers.map((provider) => [provider.id, provider])), [providers]);
  const cardProps = { rpc, refresh, providers: providerMap };
  const sdk = useSdk();
  const navigate = useRoomNavigate();

  async function openArtifact(path: string) {
    try {
      const { primaryHostId } = await sdk.system.config();
      if (!primaryHostId || !navigate.experimental_openFilePreview({
        target: { kind: "host", hostId: primaryHostId, path: path.replace(/\\/g, "/") },
        location: null,
      })) {
        toast.error("Couldn’t open the file preview.");
      }
    } catch {
      toast.error("Couldn’t open the file preview.");
    }
  }

  const workspace = scope === "all";
  const view = selected === "workers" && !external?.enabled ? "all" : selected;
  const showSubagents = view === "all" || view === "subagents";
  const showWorkers = external?.enabled && (view === "all" || view === "workers");
  const showLoops = view === "all" || view === "loops";
  const children = data?.subagents.filter((child) => showArchived || child.archivedAt === null) ?? [];
  const workers = data?.crewRuns ?? [];
  const loops = data?.loops ?? [];
  const now = useLiveNow(
    (showSubagents && children.some(isLiveSubagent)) ||
    (!!showWorkers && workers.some(isActiveCrewRun)) ||
    (showLoops && loops.some(isActiveLoop)),
  );
  const active: ReactNode[] = [];
  const history: HistoryItem[] = [];

  if (showSubagents) for (const child of children) {
    const key = "subagent-" + child.id;
    if (isLiveSubagent(child)) {
      active.push(<SubagentCard key={key} child={child} workspace={workspace} now={now} {...cardProps} />);
    } else {
      history.push({
        key, at: child.updatedAt, title: subagentTitle(child, workspace), projectName: child.projectName,
        status: child.archivedAt === null || child.status === "error" ? formatThreadStatus(child.status) : "Archived",
        category: "subagent", providerId: child.providerId,
        children: <SubagentCard child={child} workspace={workspace} history {...cardProps} />,
      });
    }
  }

  if (showWorkers) for (const run of workers) {
    const key = "worker-" + run.id;
    if (isActiveCrewRun(run)) {
      active.push(<WorkerCard key={key} run={run} providers={providerMap} now={now} openArtifact={openArtifact} />);
    } else {
      const byline = [run.name ? redactIds(run.name) : null, formatDuration(run.durationMs)].filter(Boolean).join(" · ");
      history.push({
        key, at: run.updatedAt, title: redactIds(run.title), byline, projectName: run.projectName,
        status: formatCrewStatus(run.state, run.outcome),
        category: "worker", providerId: run.provider ? mapCrewProviderToCloudroomId(run.provider) : null,
        children: <WorkerCard run={run} providers={providerMap} history openArtifact={openArtifact} />,
      });
    }
  }

  if (showLoops) for (const loop of loops) {
    const key = `loop-${loop.projectId}-${loop.id}`;
    if (isActiveLoop(loop) || !loop.isCompletedOneShot) {
      active.push(<LoopCard key={key} loop={loop} threadId={threadId} {...cardProps} />);
    } else {
      history.push({
        key, at: timestampMs(loop.lastRunAt ?? loop.updatedAt), title: redactIds(loop.name),
        status: loopStatus(loop), projectName: loop.projectName,
        category: "loop", providerId: loop.execution.mode === "agent" ? loop.execution.providerId : null,
        children: <LoopCard loop={loop} threadId={threadId} history {...cardProps} />,
      });
    }
  }

  history.sort((a, b) => (timestampMs(b.at) ?? -Infinity) - (timestampMs(a.at) ?? -Infinity));
  const more = Math.max(0, history.length - historyLimit);
  const empty = active.length === 0 && history.length === 0;
  const showArchivedLoading = showSubagents && awaitingArchived && !data?.subagentsWarning;
  const warnings = [
    showSubagents && data?.subagentsWarning,
    showWorkers && (data?.crewWarning ?? (data?.crewCoverage === "partial" ? "Some external runs may be missing." : null)),
    showLoops && data?.loopsWarning,
  ].filter((warning): warning is string => typeof warning === "string" && warning.length > 0);
  const workspaceLiveCount = scope === "thread" ? data?.fleet.workspaceLiveCount ?? 0 : 0;
  const fleetVisible = !!data && (data.fleet.needsInputCount > 0 || data.fleet.runningCount > 0 || data.fleet.activeLoopsCount > 0);
  const showEmpty = !!data && empty && !warnings.length && !workspaceLiveCount && !showArchivedLoading;

  const hasNotices = !!(data && fleetVisible) || failed || !data || (data && showArchivedLoading) ||
    workspaceLiveCount > 0 || showEmpty;
  const footnote = warnings.length > 0 && (
    <div className={cn("flex flex-col items-center gap-1 pt-3 text-center text-[11px] text-muted-foreground",
      history.length > 0 ? "mt-auto" : "mt-auto px-3 pb-3")}>
      {warnings.map((warning) => <p key={warning} role="status" className="inline-flex items-center gap-1.5">
        <Icon name="Info" className="size-3.5 shrink-0" />{warning}
      </p>)}
    </div>
  );

  return (
    <div className="flex h-full min-h-0 flex-col bg-background text-foreground">
      <div className="sticky top-0 z-10 shrink-0 border-b border-border bg-background">
        <div role="group" aria-label="Filter activity" className="flex flex-wrap items-center gap-1 px-3 pt-2.5 pb-1.5">
          <FilterTab view="all" label="All" pressed={view === "all"} onClick={() => setSelected("all")} />
          <FilterTab view="subagents" label={workspace ? "Threads" : "Subagents"} pressed={view === "subagents"}
            count={data && !data.subagentsWarning ? children.length : null} onClick={() => setSelected("subagents")} />
          {external?.enabled && <FilterTab view="workers" label={external.label} pressed={view === "workers"} truncate
            count={data && data.crewCoverage !== "unavailable" ? workers.length : null} onClick={() => setSelected("workers")} />}
          <FilterTab view="loops" label="Loops" pressed={view === "loops"}
            count={data && !data.loopsWarning ? loops.length : null} onClick={() => setSelected("loops")} />
        </div>
        <div className="flex items-center gap-1 pl-1.5 pr-2">
          <div role="group" aria-label="Activity scope" className="flex min-w-0 items-center">
            <ScopeTab pressed={scope === "thread"} onClick={() => setScope("thread")}>This thread</ScopeTab>
            <ScopeTab pressed={scope === "project"} onClick={() => setScope("project")}>Project</ScopeTab>
            <ScopeTab pressed={workspace} onClick={() => setScope("all")}>All projects</ScopeTab>
          </div>
          <div className="ml-auto flex shrink-0 items-center gap-1">
            {showSubagents && <ArchivedToggle pressed={showArchived} onClick={() => setShowArchived(!showArchived)} />}
            <Button type="button" variant="ghost" size="icon" className="size-7 pointer-coarse:size-10"
              aria-label="Refresh activity" disabled={loading} onClick={() => void refresh()}>
              <Icon name="RotateCcw" className={cn("size-3.5", loading && "motion-safe:animate-spin")} />
            </Button>
          </div>
        </div>
      </div>
      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto">
        {hasNotices && <div className={cn("space-y-2 px-3 pt-3", active.length === 0 && "pb-3.5")}>
          {data && <FleetStrip fleet={data.fleet} all={workspace} />}
          {failed && <p role="alert" className="text-xs text-destructive">Activity couldn’t load. Use Refresh to try again.</p>}
          {!data && !failed && <p role="status" className="text-xs text-muted-foreground">Loading activity…</p>}
          {data && showArchivedLoading && <p role="status" className="text-xs text-muted-foreground">Loading archived {workspace ? "threads" : "subagents"}…</p>}
          {workspaceLiveCount > 0 && <button type="button" onClick={() => setScope("all")}
            className={FOCUS_RING + " flex w-full items-center justify-between gap-2 rounded-lg border border-border bg-card px-2.5 py-2 text-left text-xs font-medium text-foreground shadow-xs transition-colors hover:bg-accent"}>
            <span className="inline-flex min-w-0 items-center gap-2">
              <LiveDot />
              <span className="truncate">{workspaceLiveCount} active across other projects</span>
            </span>
            <span className="inline-flex shrink-0 items-center gap-0.5 font-semibold text-foreground">View All projects<Icon name="ChevronRight" className="size-3" /></span>
          </button>}
          {showEmpty && <p className="text-xs text-muted-foreground">No activity in this view.</p>}
        </div>}
        {active.length > 0 && <section aria-label="Active now" className="px-3 pt-3 pb-5">
          <div className="mb-2.5">
            <SectionHeader icon="Zap" title="Active now" badgeClass={`border border-primary bg-primary text-primary-foreground ${LIME_EDGE}`}>
              <span className="ml-auto inline-flex items-center gap-1.5 text-xs font-medium tabular-nums text-foreground">
                <LiveDot />{active.length} live
              </span>
            </SectionHeader>
          </div>
          <ul className="space-y-2">{active}</ul>
        </section>}
        {history.length > 0 && <section aria-label="Recent history" className={cn(
          "flex flex-1 flex-col bg-muted/50 px-2.5 pt-3.5 pb-4", (active.length > 0 || hasNotices) && "border-t border-border")}>
          <div className="mb-2 px-1">
            <SectionHeader icon="Clock" title="Recent history" badgeClass="border border-border bg-background text-muted-foreground">
              <span className="ml-auto text-xs font-medium tabular-nums text-muted-foreground">{history.length}</span>
            </SectionHeader>
          </div>
          <ul className="space-y-1">
            {(showAllHistory ? history : history.slice(0, historyLimit)).map(({ key, ...item }, index) => {
              const defaultExpanded = index < expandedHistoryCount;
              return <HistoryRow key={key} {...item} providers={providerMap} expanded={overrides[key] ?? defaultExpanded}
                onToggle={() => setOverrides((current) => ({ ...current, [key]: !(current[key] ?? defaultExpanded) }))} />;
            })}
          </ul>
          {more > 0 && <button type="button" aria-expanded={showAllHistory} onClick={() => setShowAllHistory(!showAllHistory)}
            className="mx-auto mt-3 flex h-7 items-center gap-1.5 rounded-full border border-border bg-background px-3.5 text-xs font-medium text-foreground shadow-sm transition-colors hover:bg-accent pointer-coarse:h-10 focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring">
            {showAllHistory ? "Show fewer" : "Show " + more + " more"}
            <Icon name="ChevronDown" className={cn("size-3.5 text-muted-foreground transition-transform", showAllHistory && "rotate-180")} />
          </button>}
          {footnote}
        </section>}
        {history.length === 0 && footnote}
      </div>
    </div>
  );
}

function ActivityPanel({ threadId }: PluginThreadPanelProps) {
  useEffect(() => { rememberAutoOpened(threadId); }, [threadId]);
  return <ActivityPanelContent key={threadId} threadId={threadId} />;
}

let autoOpenedFallback: string[] = [];

function readAutoOpened(): string[] {
  try {
    const parsed: unknown = JSON.parse(window.localStorage.getItem(AUTO_OPENED_KEY) ?? "[]");
    if (Array.isArray(parsed)) return parsed.filter((id): id is string => typeof id === "string");
    return [];
  } catch {
    return autoOpenedFallback;
  }
}

function rememberAutoOpened(threadId: string) {
  autoOpenedFallback = rememberAutoOpenedThread(autoOpenedFallback, threadId);
  try {
    window.localStorage.setItem(AUTO_OPENED_KEY, JSON.stringify(rememberAutoOpenedThread(readAutoOpened(), threadId)));
  } catch { /* Keep the in-memory fallback only. */ }
}

function ActivityHeaderContent({ threadId, isCompactViewport }: PluginThreadHeaderActionProps) {
  const navigate = useRoomNavigate();
  const { values: settingValues, isLoading: settingsLoading } = useSettings();
  const autoOpenMode = parseAutoOpenMode(settingValues?.autoOpenPanel);
  const { data } = useActivity(threadId, "thread", false, false);
  const open = data?.subagents.filter(isLiveSubagent) ?? [];
  const activeCrew = data?.crewRuns.filter(isActiveCrewRun) ?? [];
  const loops = data?.loops.filter(isActiveLoop) ?? [];
  const needsInput = open.some((child) => child.hasPendingInteraction);
  const pulsing = open.length > 0 || activeCrew.length > 0 || loops.some((loop) => loop.lastRunStatus === "running");
  const count = open.length + activeCrew.length + loops.length;
  useEffect(() => {
    if (settingsLoading) return;
    if (!shouldAutoOpenPanel({
      mode: autoOpenMode, isCompactViewport, alreadyOpened: readAutoOpened().includes(threadId), activeCount: count,
    })) return;
    if (navigate.openThreadPanel({ actionId: "activity", title: TITLE })) rememberAutoOpened(threadId);
  }, [settingsLoading, autoOpenMode, isCompactViewport, count, threadId, navigate]);
  return (
    <button type="button" className="inline-flex h-7 items-center gap-1.5 rounded-md px-2 text-xs font-medium hover:bg-accent hover:text-accent-foreground focus-visible:outline focus-visible:outline-2 focus-visible:outline-ring"
      title={TITLE} aria-label={count ? `${TITLE}, ${count} active${needsInput ? ", needs input" : ""}` : TITLE}
      onClick={() => {
        if (navigate.openThreadPanel({ actionId: "activity", title: TITLE })) {
          rememberAutoOpened(threadId);
        } else {
          toast.error("Couldn’t open Subagents & Loops.");
        }
      }}>
      <Icon name="Workflow" className="size-3.5" />
      {!isCompactViewport && <span>{TITLE}</span>}
      {pulsing && <LiveDot input={needsInput} />}
      {count > 0 && <span aria-hidden="true"
        className="rounded-full bg-muted px-1.5 text-[10px] tabular-nums text-muted-foreground">{count}</span>}
    </button>
  );
}

function ActivityHeaderButton(props: PluginThreadHeaderActionProps) {
  return <ActivityHeaderContent key={props.threadId} {...props} />;
}

export default definePluginApp((app) => {
  app.slots.threadPanelAction({
    id: "activity",
    title: TITLE,
    icon: "Workflow",
    layout: "flush",
    run: ({ openPanel }) => { openPanel({ title: TITLE }); },
    component: ActivityPanel,
  });
  app.slots.experimental_threadHeaderAction({
    id: "activity-pill",
    title: TITLE,
    component: ActivityHeaderButton,
  });
});
