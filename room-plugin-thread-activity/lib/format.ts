export type ThreadStatus = "active" | "starting" | "stopping" | "idle" | "error" | "pending";
export type Timestamp = number | string | null | undefined;

const providerNames = new Map([
  ["acp-antigravity", "Antigravity"],
  ["antigravity", "Antigravity"],
  ["claude-code", "Claude Code"],
  ["codex", "Codex"],
  ["acp-grok", "Grok"],
  ["pi", "Pi"],
  ["gemini-cli", "Gemini CLI"],
  ["opencode", "OpenCode"],
]);

const crewProviders = new Map([
  ["openai", "codex"],
  ["anthropic", "claude-code"],
  ["google", "acp-antigravity"],
  ["xai", "acp-grok"],
]);

export function mapCrewProviderToCloudroomId(provider: string): string {
  const id = provider.trim().toLowerCase();
  return crewProviders.get(id) ?? id;
}

export function isActiveCrewRun(run: { state: string }): boolean {
  return ["running", "queued", "starting", "stopping"].includes(run.state);
}

export function formatCrewStatus(state: string, outcome?: string | null): string {
  const status = state === "succeeded" ? "done" : state === "done" ? outcome?.trim() || state : state;
  return status.replace(/[-_]+/g, " ").replace(/^./, (letter) => letter.toUpperCase());
}

export function formatDuration(ms: number | null | undefined): string | null {
  if (typeof ms !== "number" || !Number.isFinite(ms) || ms < 0) return null;
  const seconds = Math.floor(ms / 1_000);
  const parts: string[] = [];
  if (seconds >= 3_600) parts.push(`${Math.floor(seconds / 3_600)}h`);
  if (seconds >= 60) parts.push(`${Math.floor(seconds / 60) % 60}m`);
  parts.push(`${seconds % 60}s`);
  return parts.join(" ");
}

function taskLines(task: string | null | undefined): string[] {
  const lines = (task ?? "").split(/\r?\n/).map((line) => redactIds(line.trim())
    .replace(/\b\d{9,}\b/g, "")
    .replace(/[ \t]{2,}/g, " ")
    .replace(/[ \t]+([.,;:!?)])/g, "$1")
    .replace(/,(?:\s*,)+/g, ",")
    .replace(/,?\s+(?:and|or)(?=[.,;:!?]|$)/gi, "")
    .replace(/,+(?=[.;:!?]|$)/g, "")
    .replace(/^#{1,6}\s+|^[-•]\s+|^>\s*/g, "")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/\*\*|__|`+/g, "")
    .replace(/(^|\s)[*_]([^*_]+)[*_](?=\s|[.,!?;:]|$)/g, "$1$2")
    .replace(/\s+/g, " ").trim());
  const taskIndex = lines.findIndex((line) => /^task(?::|$)/i.test(line));
  return lines.slice(Math.max(taskIndex, 0)).map((line) => line.replace(/^task:\s*/i, ""))
    .filter((line) => line && !/^(?:["“]?you are\b|target directory\b|crew assignment\b|(?:asked by|working folder|rules|worker access):|(?:the )?task$|[-*_]{3,}$)/i.test(line) &&
      !/^(?:[a-z]:[\\/]|\/)/i.test(line));
}

function firstSentence(line: string): string {
  return line.match(/^.*?[.!?](?=\s|$)/)?.[0] ?? line;
}

export function extractCrewHeadline(task: string | null | undefined, fallbackName: string): string {
  const [line] = taskLines(task);
  return firstSentence(line ?? fallbackName).slice(0, 90).trimEnd();
}

export function extractCrewSummary(task: string | null | undefined, headline: string): string | null {
  const [first, ...rest] = taskLines(task);
  if (!first) return null;
  const lead = firstSentence(first);
  const normalized = (value: string) => value.trim().replace(/[.!?]+$/, "").toLowerCase();
  const detail = normalized(lead.slice(0, 90)) === normalized(headline) ? first.slice(lead.length) : first;
  return [detail, ...rest].map((line) => line.trim())
    .filter((line) => line && normalized(line) !== normalized(headline))
    .join(" ").slice(0, 160).trimEnd() || null;
}

const threadStatuses = {
  active: "Running",
  starting: "Starting",
  stopping: "Stopping",
  idle: "Idle",
  error: "Failed",
  pending: "Queued",
} satisfies Record<ThreadStatus, string>;

export function formatProvider(id: string): string {
  return providerNames.get(id) ?? id.replace(/^(?:acp)[-_/]/i, "")
    .replace(/[-_/]+/g, " ").replace(/\b[a-z]/g, (letter) => letter.toUpperCase());
}

export function formatModel(model: string): string {
  const name = model.trim().split("/").at(-1) ?? model;
  const title = (part: string) => part.replace(/^[a-z]/i, (letter) => letter.toUpperCase());
  const humanize = (part: string) => part.split(/[-_]+/).map(title).join(" ");
  const claude = name.match(/^claude-(opus|sonnet|haiku|fable)-(\d+)(?:[-.](\d{1,2})(?=-|$))?(?:-(.*))?$/i);
  if (claude) {
    const [, family, major, minor, suffix] = claude;
    const version = minor ? `${major}.${minor}` : major;
    return [title(family), version, suffix && !/^\d{8}$/.test(suffix) ? humanize(suffix) : null].filter(Boolean).join(" ");
  }
  const gpt = name.match(/^gpt-(\d+(?:\.\d+)*(?:o)?)(?:-(.+))?$/i);
  if (gpt) return `GPT-${gpt[1]}${gpt[2] ? ` ${humanize(gpt[2])}` : ""}`;
  return humanize(name);
}

export function formatThreadStatus(status: ThreadStatus, hasPendingInteraction = false): string {
  return hasPendingInteraction ? "Needs input" : threadStatuses[status];
}

export function isRunning(status: ThreadStatus): boolean {
  return status === "active" || status === "starting" || status === "stopping";
}

type ActivityThread = {
  projectId: string; archivedAt: number | null; status: ThreadStatus; hasPendingInteraction: boolean;
};

function isRunningThread(status: ThreadStatus): boolean {
  return isRunning(status) || status === "pending";
}

export function isLiveSubagent(thread: ActivityThread): boolean {
  return thread.archivedAt === null && (thread.hasPendingInteraction || isRunningThread(thread.status));
}

export function compareActivityThreads(
  a: ActivityThread & { updatedAt: number },
  b: ActivityThread & { updatedAt: number },
): number {
  return Number(b.archivedAt === null && b.hasPendingInteraction) - Number(a.archivedAt === null && a.hasPendingInteraction) ||
    Number(isLiveSubagent(b)) - Number(isLiveSubagent(a)) || b.updatedAt - a.updatedAt;
}

type ActivityLoop = { projectId: string; enabled: boolean; lastRunStatus: string | null };

export function isActiveLoop(loop: ActivityLoop): boolean {
  return loop.enabled || loop.lastRunStatus === "running";
}

export function summarizeFleet(
  threads: readonly ActivityThread[],
  workers: readonly { projectId?: string | null; state: string }[],
  loops: readonly ActivityLoop[],
) {
  const liveThreads = threads.filter(isLiveSubagent);
  const liveWorkers = workers.filter(isActiveCrewRun);
  const activeLoops = loops.filter(isActiveLoop);
  const needsInputCount = liveThreads.filter((thread) => thread.hasPendingInteraction).length;
  const runningLoops = activeLoops.filter((loop) => loop.lastRunStatus === "running").length;
  const projects = new Set([...liveThreads, ...liveWorkers, ...activeLoops].map((item) => item.projectId).filter(Boolean));
  return {
    runningCount: liveThreads.length - needsInputCount + liveWorkers.length + runningLoops,
    needsInputCount,
    activeLoopsCount: activeLoops.length,
    activeProjectCount: projects.size,
  };
}

export function timestampMs(value: Timestamp): number | null {
  const ms = typeof value === "string" ? Date.parse(value) : value;
  return typeof ms === "number" && Number.isFinite(ms) && Math.abs(ms) <= 8.64e15 ? ms : null;
}

export function formatElapsed(value: Timestamp, now: number): string | null {
  const time = timestampMs(value);
  return time === null ? null : formatDuration(Math.max(0, now - time));
}

export function formatRelativeTime(value: Timestamp, now = Date.now()): string | null {
  const time = timestampMs(value);
  if (time === null) return null;
  const delta = time - now;
  const seconds = Math.floor(Math.abs(delta) / 1_000);
  if (seconds < 10) return "just now";
  let amount = `${seconds}s`;
  if (seconds >= 86_400) amount = `${Math.floor(seconds / 86_400)}d`;
  else if (seconds >= 3_600) amount = `${Math.floor(seconds / 3_600)}h`;
  else if (seconds >= 60) amount = `${Math.floor(seconds / 60)}m`;
  return delta > 0 ? `in ${amount}` : `${amount} ago`;
}

type LoopTrigger = { triggerType: string; cron?: string; intervalSeconds?: number };

export function formatTrigger(trigger: LoopTrigger | null | undefined): string {
  switch (trigger?.triggerType) {
    case "schedule": return trigger.cron ? `Schedule · ${trigger.cron}` : "Schedule";
    case "interval": {
      const seconds = trigger.intervalSeconds;
      if (!seconds) return "Repeating schedule";
      if (seconds % 3_600 === 0) return `Every ${seconds / 3_600}h`;
      if (seconds % 60 === 0) return `Every ${seconds / 60}m`;
      return `Every ${seconds}s`;
    }
    case "once": return "One-shot wake";
    case "webhook": return "Webhook";
    default: return "Background loop";
  }
}

export function loopScope(loop: {
  execution?: { targetThreadId?: string | null } | null;
  createdByThreadId?: string | null;
  lastRunThreadId?: string | null;
}, threadId: string): "thread" | "project" {
  return [loop.execution?.targetThreadId, loop.createdByThreadId, loop.lastRunThreadId].includes(threadId)
    ? "thread" : "project";
}

export function isCompletedOneShot(loop: {
  trigger?: LoopTrigger | null;
  enabled: boolean;
  runCount: number;
}): boolean {
  return loop.trigger?.triggerType === "once" && !loop.enabled && loop.runCount > 0;
}

export function isScheduledSoon(loop: { enabled: boolean; nextRunAt?: Timestamp }, now = Date.now()): boolean {
  const next = timestampMs(loop.nextRunAt);
  return loop.enabled && next !== null && Math.abs(next - now) <= 5 * 60_000;
}

export function redactIds(text: string): string {
  const stripped = text
    .replace(/\s*\(\d{8}-\d{4,6}[^)]*(?:\)|$)/g, "")
    .replace(/\b(?:\d{8}-\d{6}-[a-z0-9-]+|[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}|(?:thr|auto|proj)_[a-z0-9_-]+)\b/gi, "");
  if (stripped === text) return text;
  return stripped
    .replace(/\(\s*\)/g, "")
    .replace(/[ \t]{2,}/g, " ")
    .replace(/[ \t]+([.,;:!?)])/g, "$1")
    .replace(/,(?:\s*,)+/g, ",")
    .replace(/,?\s+(?:and|or)(?=[.,;:!?]|$)/gi, "")
    .replace(/,+(?=[.;:!?]|$)/g, "")
    .replace(/[\s:·,-]+$/, "")
    .trim();
}

export type AutoOpenMode = "off" | "always" | "active";

export function parseAutoOpenMode(value: unknown): AutoOpenMode {
  return value === "always" || value === "active" ? value : "off";
}

export function shouldAutoOpenPanel({ mode, isCompactViewport, alreadyOpened, activeCount }: {
  mode: AutoOpenMode; isCompactViewport: boolean; alreadyOpened: boolean; activeCount: number;
}): boolean {
  if (mode === "off" || isCompactViewport || alreadyOpened) return false;
  return mode === "always" || activeCount > 0;
}

export function rememberAutoOpenedThread(existing: readonly string[], threadId: string, maxEntries = 500): string[] {
  const next = [...existing.filter((id) => id !== threadId), threadId];
  return next.slice(Math.max(0, next.length - Math.max(0, Math.trunc(maxEntries))));
}
