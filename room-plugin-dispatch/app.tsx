import "./app.css";
import {
  useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore,
  type KeyboardEvent as ReactKeyboardEvent,
} from "react";
import {
  definePluginApp, useRealtime, useRealtimeConnectionState, useRoomContext, useRoomNavigate, useRpc, useSettings,
  type ExperimentalSidebarFooterDisclosureProps, type PluginRpcClient,
} from "@cloudroom-dev/plugin-sdk/app";
import type { DispatchSlip, DispatchState, Placement, SlipKind } from "./lib/schemas";
import type { rpcContract } from "./server";

type Rpc = PluginRpcClient<typeof rpcContract>;

/* ------------------------------------------------------------------ */
/* Shared store: one copy of Dispatch state for the overlay and footer */
/* ------------------------------------------------------------------ */

type Snapshot = {
  state: DispatchState | null;
  loadError: boolean;
  actionError: string | null;
  /** Slips hidden optimistically while their clear/snooze/open call runs. */
  hidden: ReadonlySet<string>;
  collapsed: boolean;
  selectedId: string | null;
  /** Short result shown after the last slip leaves the deck. */
  note: string | null;
  announce: string;
  /** Server clock minus local clock, so ages match the server. */
  clockOffset: number;
};

let snap: Snapshot = {
  state: null, loadError: false, actionError: null, hidden: new Set(), collapsed: false,
  selectedId: null, note: null, announce: "", clockOffset: 0,
};
const listeners = new Set<() => void>();
let currentRpc: Rpc | null = null;
let generation = 0;
let scheduled = false;
let noteTimer: ReturnType<typeof setTimeout> | undefined;

function set(patch: Partial<Snapshot>) {
  snap = { ...snap, ...patch };
  for (const listener of listeners) listener();
}
function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
const getSnapshot = () => snap;

/** Coalesces refreshes from both surfaces into one request; only the newest reply is applied. */
function refresh() {
  if (scheduled || !currentRpc) return;
  scheduled = true;
  queueMicrotask(() => {
    scheduled = false;
    const rpc = currentRpc;
    if (!rpc) return;
    const mine = ++generation;
    rpc.call("dispatch_state").then((next) => {
      if (mine !== generation) return;
      const activeIds = new Set(next.active.map((slip) => slip.id));
      const hidden = new Set([...snap.hidden].filter((id) => activeIds.has(id)));
      set({ state: next, loadError: false, hidden, clockOffset: next.now - Date.now() });
    }, () => {
      if (mine !== generation) return;
      // Keep the last good state on screen; the footer says it may be stale.
      set({ loadError: true });
    });
  });
}

function visibleSlips(s: Snapshot) {
  return (s.state?.active ?? []).filter((slip) => !s.hidden.has(slip.id));
}

function showNote(note: string) {
  clearTimeout(noteTimer);
  set({ note });
  noteTimer = setTimeout(() => set({ note: null }), 2600);
}

type SlipAction = "open" | "snooze" | "clear";

async function runSlipAction(rpc: Rpc, slip: DispatchSlip, action: SlipAction, open?: (threadId: string) => void) {
  if (snap.hidden.has(slip.id)) return;
  const visible = visibleSlips(snap);
  const at = visible.findIndex((item) => item.id === slip.id);
  const neighbour = visible[at + 1] ?? visible[at - 1] ?? null;
  set({
    hidden: new Set([...snap.hidden, slip.id]), actionError: null,
    selectedId: neighbour?.id ?? null,
  });
  try {
    if (action === "open" && slip.threadId && open) open(slip.threadId);
    let result: string;
    if (action === "snooze") {
      const reply = await rpc.call("dispatch_snooze", { id: slip.id, minutes: 15 });
      result = reply.snoozedUntil === null ? "That slip was already cleared"
        : `Snoozed until ${new Date(reply.snoozedUntil - snap.clockOffset).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}`;
    } else {
      await rpc.call("dispatch_ack", { id: slip.id });
      result = action === "open" ? (slip.threadId ? `Opened ${slip.threadTitle ?? "the thread"}` : "Got it") : `Cleared ${slip.serial}`;
    }
    if (!neighbour) showNote(result);
    set({ announce: result });
    refresh();
  } catch {
    const hidden = new Set(snap.hidden);
    hidden.delete(slip.id);
    const verb = action === "snooze" ? "snooze" : action === "open" ? "open" : "clear";
    set({
      hidden, selectedId: slip.id,
      actionError: `Couldn’t ${verb} “${slip.title}”. It’s back on the deck; try again.`,
    });
  }
}

/** Registers this surface's RPC client and keeps the shared store fresh. */
function useDispatch() {
  const rpc = useRpc<typeof rpcContract>();
  const connection = useRealtimeConnectionState();
  useEffect(() => {
    currentRpc = rpc;
    refresh();
  }, [rpc, connection]);
  useRealtime("dispatch-changed", refresh);
  const s = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  return { rpc, s, connection };
}

/** Server-aligned time read at render; also re-renders every 30 seconds while the window is visible. */
function useNow(offset: number) {
  const [, setTick] = useState(0);
  useEffect(() => {
    const tick = () => { if (document.visibilityState === "visible") setTick((n) => n + 1); };
    const timer = setInterval(tick, 30_000);
    document.addEventListener("visibilitychange", tick);
    return () => { clearInterval(timer); document.removeEventListener("visibilitychange", tick); };
  }, []);
  return Date.now() + offset;
}

function relativeAge(createdAt: number, now: number) {
  const minutes = Math.floor(Math.max(0, now - createdAt) / 60_000);
  if (minutes < 1) return "Just now";
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.floor(hours / 24)}d ago`;
}

const kindLabel: Record<SlipKind, string> = { done: "Done", input: "Needs input", error: "Failed", info: "Info" };

/* ------------------------------------------------------------------ */
/* Soft two-note chime                                                 */
/* ------------------------------------------------------------------ */

function chime() {
  let ctx: AudioContext | null = null;
  try {
    const AudioCtor = window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtor) return;
    ctx = new AudioCtor();
    const start = ctx.currentTime + 0.01;
    for (const [frequency, delay] of [[523.25, 0], [783.99, 0.12]] as const) {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = "sine";
      osc.frequency.value = frequency;
      gain.gain.setValueAtTime(0.0001, start + delay);
      gain.gain.exponentialRampToValueAtTime(0.05, start + delay + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, start + delay + 0.13);
      osc.connect(gain).connect(ctx.destination);
      osc.start(start + delay);
      osc.stop(start + delay + 0.14);
    }
    const closing = ctx;
    setTimeout(() => { void closing.close().catch(() => undefined); }, 450);
  } catch {
    if (ctx) void ctx.close().catch(() => undefined);
    // Audio is optional; a blocked or missing AudioContext must never break Dispatch.
  }
}

/* ------------------------------------------------------------------ */
/* Brain Triage avoidance                                              */
/* ------------------------------------------------------------------ */

const TRIAGE_SELECTOR = '[aria-label="Brain Triage Ticket Deck"]';

/** Bottom offset that keeps Dispatch above a visible Brain Triage deck in the same corner. */
function useTriageLift(enabled: boolean) {
  const [lift, setLift] = useState<number | null>(null);
  useEffect(() => {
    if (!enabled) { setLift(null); return; }
    let frame = 0;
    let observed: Element | null = null;
    const resize = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(() => schedule());
    function measure() {
      frame = 0;
      const deck = document.querySelector(TRIAGE_SELECTOR);
      if (deck !== observed) {
        if (observed) resize?.unobserve(observed);
        observed = deck;
        if (deck) resize?.observe(deck);
      }
      if (!deck) { setLift(null); return; }
      const rect = deck.getBoundingClientRect();
      const style = getComputedStyle(deck);
      const visible = rect.width > 0 && rect.height > 0 && style.visibility !== "hidden" &&
        rect.right > window.innerWidth / 2 && rect.top < window.innerHeight;
      setLift(visible ? Math.max(20, Math.round(window.innerHeight - rect.top + 12)) : null);
    }
    function schedule() { if (!frame) frame = requestAnimationFrame(measure); }
    const mutations = new MutationObserver(schedule);
    mutations.observe(document.body, { childList: true, subtree: true });
    window.addEventListener("resize", schedule);
    schedule();
    return () => {
      mutations.disconnect();
      resize?.disconnect();
      window.removeEventListener("resize", schedule);
      if (frame) cancelAnimationFrame(frame);
    };
  }, [enabled]);
  return lift;
}

/* ------------------------------------------------------------------ */
/* Overlay                                                             */
/* ------------------------------------------------------------------ */

const Chevron = ({ up = false }: { up?: boolean }) => (
  <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true">
    <path d={up ? "M3 8.5l4-4 4 4" : "M3 5.5l4 4 4-4"} fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);
const Step = ({ dir }: { dir: "prev" | "next" }) => (
  <svg width="12" height="12" viewBox="0 0 12 12" aria-hidden="true">
    <path d={dir === "prev" ? "M7.5 2.5 4 6l3.5 3.5" : "M4.5 2.5 8 6 4.5 9.5"} fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);

function isTyping(target: EventTarget | null) {
  return target instanceof HTMLElement &&
    (target.closest("input, textarea, select, [contenteditable]:not([contenteditable='false'])") !== null);
}

function Overlay() {
  const { rpc, s } = useDispatch();
  const navigate = useRoomNavigate();
  const { values } = useSettings();
  const configured = values?.placement;
  const placement: Placement = configured === "top-center" || configured === "bottom-center" ? configured : "bottom-right";
  const lift = useTriageLift(placement === "bottom-right");
  const now = useNow(s.clockOffset);
  const titleId = useId();
  const asideRef = useRef<HTMLElement>(null);
  const plateRef = useRef<HTMLElement>(null);
  const pillRef = useRef<HTMLButtonElement>(null);
  const focusNext = useRef<"plate" | "pill" | null>(null);
  const seen = useRef<Set<string> | null>(null);

  const visible = visibleSlips(s);
  const sound = values?.sound === "soft";
  const muted = s.state?.mutedUntil !== null && s.state?.mutedUntil !== undefined;

  // Chime and surface genuinely new slips; never on first load and never by moving focus.
  const activeKey = (s.state?.active ?? []).map((slip) => slip.id).join(",");
  useEffect(() => {
    const active = s.state?.active;
    if (!active) return;
    if (seen.current === null) { seen.current = new Set(active.map((slip) => slip.id)); return; }
    const fresh = active.filter((slip) => !seen.current!.has(slip.id));
    for (const slip of fresh) seen.current.add(slip.id);
    if (fresh.length === 0) return;
    const first = fresh[0]!;
    const userInside = asideRef.current?.contains(document.activeElement) ?? false;
    set({
      collapsed: false,
      selectedId: userInside ? snap.selectedId : first.id,
      announce: `New dispatch: ${kindLabel[first.kind]}. ${first.title}`,
    });
    if (sound && !muted) chime();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeKey]);

  useLayoutEffect(() => {
    const target = focusNext.current;
    focusNext.current = null;
    if (target === "plate") plateRef.current?.focus();
    if (target === "pill") pillRef.current?.focus();
  });

  const index = Math.max(0, visible.findIndex((slip) => slip.id === s.selectedId));
  const slip = visible[index];
  const style = placement === "bottom-right" && lift !== null ? { bottom: lift } : undefined;
  const live = <div className="dsp-sr" role="status" aria-live="polite">{s.announce}</div>;

  if (!slip && !s.note) return live;

  const focusInside = () => asideRef.current?.contains(document.activeElement) ?? false;
  const collapse = () => { if (focusInside()) focusNext.current = "pill"; set({ collapsed: true }); };
  const expand = () => { focusNext.current = "plate"; set({ collapsed: false }); };
  const step = (by: number) => {
    if (visible.length < 2) return;
    set({ selectedId: visible[(index + by + visible.length) % visible.length]!.id, actionError: null });
  };
  const act = (action: SlipAction) => {
    if (!slip) return;
    if (focusInside()) focusNext.current = "plate";
    void runSlipAction(rpc, slip, action, (threadId) => navigate.toThread(threadId));
  };

  function onKeyDown(event: ReactKeyboardEvent<HTMLElement>) {
    if (event.ctrlKey || event.metaKey || event.altKey || isTyping(event.target)) return;
    const onControl = event.target !== plateRef.current && event.target instanceof HTMLElement &&
      event.target.closest("button") !== null;
    let handled = true;
    if (event.key === "Escape") { if (!s.collapsed) collapse(); }
    else if (s.collapsed) handled = false;
    else if (event.key === "ArrowLeft") step(-1);
    else if (event.key === "ArrowRight") step(1);
    else if (event.key === "s" || event.key === "S") { if (!event.repeat) act("snooze"); }
    else if (event.key === "Enter" && !onControl) { if (!event.repeat) act("open"); }
    else if (event.key === " " && !onControl) { if (!event.repeat) act("clear"); }
    else handled = false;
    if (handled) event.preventDefault();
  }

  if (s.collapsed && visible.length > 0) {
    const count = visible.length;
    return (
      <>
        {live}
        <aside ref={asideRef} aria-label="Dispatch" className="dsp-tokens dsp-root" data-placement={placement}
          data-collapsed="true" style={style} onKeyDown={onKeyDown}>
          <div className="dsp-pillrow">
            <button ref={pillRef} type="button" className="dsp-pill" aria-expanded="false"
              aria-label={`Show ${count} ${count === 1 ? "dispatch" : "dispatches"}`} onClick={expand}>
              <span className="dsp-lamp dsp-lamp-sm" data-kind={visible[0]!.kind} aria-hidden="true" />
              <span><span>{count}</span> {count === 1 ? "dispatch" : "dispatches"}</span>
            </button>
          </div>
        </aside>
      </>
    );
  }

  if (!slip) {
    return (
      <>
        {live}
        <aside ref={asideRef} aria-label="Dispatch" className="dsp-tokens dsp-root" data-placement={placement} style={style}>
          <article className="dsp-plate">
            <div className="dsp-hdr">
              <span className="dsp-lamp" aria-hidden="true" />
              <span className="dsp-kind">All clear</span>
            </div>
            <div className="dsp-rule" aria-hidden="true" />
            <p className="dsp-body" style={{ marginTop: 0 }}>{s.note}. Nothing else is waiting.</p>
          </article>
        </aside>
      </>
    );
  }

  const count = visible.length;
  const age = relativeAge(slip.createdAt, now);
  const place = [slip.projectName, slip.threadTitle].filter(Boolean) as string[];
  const primary = slip.threadId ? "Open thread" : "Got it";

  return (
    <>
      {live}
      <aside ref={asideRef} aria-label="Dispatch" className="dsp-tokens dsp-root" data-placement={placement}
        style={style} onKeyDown={onKeyDown}>
        <article ref={plateRef} className="dsp-plate" tabIndex={0} aria-labelledby={titleId}
          aria-keyshortcuts="Enter S Space ArrowLeft ArrowRight Escape">
          <span className="dsp-screw dsp-s1" aria-hidden="true" />
          <span className="dsp-screw dsp-s2" aria-hidden="true" />
          <span className="dsp-screw dsp-s3" aria-hidden="true" />
          <span className="dsp-screw dsp-s4" aria-hidden="true" />
          <div className="dsp-hdr">
            <span className="dsp-lamp" data-kind={slip.kind} aria-hidden="true" />
            <span className="dsp-kind">{kindLabel[slip.kind]}</span>
            <span className="dsp-sp" />
            <span className="dsp-ctr" role="group" aria-label={`Slip ${index + 1} of ${count}`}>
              {count > 1 && (
                <button type="button" className="dsp-cap dsp-step" aria-label="Previous slip" title="Previous (←)" onClick={() => step(-1)}>
                  <Step dir="prev" />
                </button>
              )}
              <span className="dsp-flap" aria-hidden="true">{index + 1}</span>
              <span className="dsp-ctr-sep" aria-hidden="true">/</span>
              <span className="dsp-flap" aria-hidden="true">{count}</span>
              {count > 1 && (
                <button type="button" className="dsp-cap dsp-step" aria-label="Next slip" title="Next (→)" onClick={() => step(1)}>
                  <Step dir="next" />
                </button>
              )}
            </span>
            <span className="dsp-age">{age}</span>
            <button type="button" className="dsp-cap dsp-min" aria-label="Minimize dispatches" aria-expanded="true"
              title="Minimize (Esc)" onClick={collapse}>
              <Chevron />
            </button>
          </div>
          <div className="dsp-rule" aria-hidden="true" />
          <h2 id={titleId} className="dsp-title">{slip.title}</h2>
          {slip.body && <p className="dsp-body">{slip.body}</p>}
          <p className="dsp-ctx">
            {slip.source}
            <span className="dsp-ctx-narrow"> · {age}</span>
            {place.length > 0 ? " · " : ""}
            {place.length === 2 ? <><b>{place[0]}</b> · {place[1]}</> : place.length === 1 ? <b>{place[0]}</b> : null}
          </p>
          {s.actionError && <p className="dsp-alert" role="alert">{s.actionError}</p>}
          <div className="dsp-well">
            <button type="button" className="dsp-sw dsp-sw-pri" onClick={() => act("open")}>
              {primary} <kbd aria-hidden="true">↵</kbd>
            </button>
            <button type="button" className="dsp-sw" aria-label="Snooze 15 minutes" title="Snooze 15 minutes (S)" onClick={() => act("snooze")}>
              Snooze <kbd aria-hidden="true">S</kbd>
            </button>
            <button type="button" className="dsp-sw" title="Clear (Space)" onClick={() => act("clear")}>
              Clear <kbd aria-hidden="true">Space</kbd>
            </button>
          </div>
        </article>
      </aside>
    </>
  );
}

/* ------------------------------------------------------------------ */
/* Sidebar footer disclosure                                           */
/* ------------------------------------------------------------------ */

const footBtn = "dsp-foot-btn inline-flex h-8 min-w-0 items-center justify-center gap-1.5 rounded-md border border-border bg-background px-2.5 text-xs font-medium text-foreground hover:bg-accent disabled:cursor-default disabled:opacity-60";

function SidebarDispatch(_props: ExperimentalSidebarFooterDisclosureProps) {
  const { threadId } = useRoomContext();
  const navigate = useRoomNavigate();
  const { rpc, s } = useDispatch();
  const now = useNow(s.clockOffset);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  if (!s.state) {
    if (s.loadError) {
      return (
        <div className="flex flex-col gap-2 p-3 text-sm text-foreground">
          <p role="alert">Couldn’t load Dispatch.</p>
          <button type="button" className={footBtn} onClick={refresh}>Try again</button>
        </div>
      );
    }
    return (
      <div className="flex flex-col gap-2 p-3" role="status" aria-label="Loading Dispatch">
        <div className="h-4 w-24 rounded bg-muted motion-safe:animate-pulse" />
        <div className="h-8 rounded-md bg-muted motion-safe:animate-pulse" />
        <div className="h-8 rounded-md bg-muted motion-safe:animate-pulse" />
      </div>
    );
  }

  const state = s.state;
  const visible = visibleSlips(s);
  const watching = threadId !== null && state.watchedThreads.includes(threadId);
  const mutedLeft = state.mutedUntil === null ? 0 : Math.max(1, Math.ceil((state.mutedUntil - now) / 60_000));
  const badge = state.mutedUntil !== null ? `Muted · ${mutedLeft >= 60 ? `${Math.round(mutedLeft / 60)}h` : `${mutedLeft}m`} left`
    : visible.length > 0 ? `${visible.length} active`
    : s.hidden.size > 0 ? "Clearing…" : "All clear";
  const lampKind = visible[0]?.kind ?? (state.mutedUntil === null ? "done" : undefined);
  const recent = [...visible, ...state.history.filter((slip) => !visible.some((item) => item.id === slip.id))].slice(0, 4);

  async function run(key: string, failure: string, call: () => Promise<unknown>) {
    setBusy(key);
    setError(null);
    try {
      await call();
      refresh();
    } catch {
      setError(failure);
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="dsp-tokens flex flex-col gap-3 p-3 text-sm text-foreground">
      <div className="flex items-center gap-2">
        <span className="dsp-lamp dsp-lamp-xs" data-kind={lampKind} aria-hidden="true" />
        <span className="font-semibold">Dispatch</span>
        <span className="ml-auto whitespace-nowrap rounded-full border border-border bg-card px-2 py-0.5 text-xs tabular-nums text-muted-foreground">
          {badge}
        </span>
      </div>

      {s.loadError && (
        <p role="alert" className="rounded-md border border-border bg-card px-2.5 py-2 text-xs text-foreground">
          Couldn’t refresh Dispatch; this may be out of date.{" "}
          <button type="button" className="dsp-foot-btn font-medium underline underline-offset-2" onClick={refresh}>Retry</button>
        </p>
      )}

      <div className="grid grid-cols-2 gap-2">
        {threadId !== null && (
          <button type="button" className={`${footBtn} col-span-2`} disabled={busy !== null} aria-pressed={watching}
            onClick={() => run("watch", "Couldn’t update this thread’s watch.", () => rpc.call("dispatch_watch", { threadId, watch: !watching }))}>
            {watching ? "Stop watching this thread" : "Watch this thread"}
          </button>
        )}
        <button type="button" className={footBtn} disabled={busy !== null} aria-pressed={state.mutedUntil !== null}
          onClick={() => run("mute", "Couldn’t change mute.", () => rpc.call("dispatch_mute", { minutes: state.mutedUntil === null ? 60 : 0 }))}>
          {state.mutedUntil === null ? "Mute 1h" : "Unmute"}
        </button>
        <button type="button" className={footBtn} disabled={busy !== null}
          onClick={() => run("test", "Couldn’t send a test slip.", async () => {
            const reply = await rpc.call("dispatch_send", {
              kind: "done", source: "Test slip", title: "Store publish finished",
              body: "This is a test slip. Open, snooze or clear it with the switches below.",
              ...(threadId !== null ? { threadId } : {}),
            });
            set({ collapsed: false, selectedId: reply.slip.id });
          })}>
          Send test slip
        </button>
        {s.collapsed && visible.length > 0 && (
          <button type="button" className={footBtn} onClick={() => set({ collapsed: false })}>Expand overlay</button>
        )}
        {visible.length > 0 && (
          <button type="button" className={footBtn} disabled={busy !== null}
            onClick={() => run("clear", "Couldn’t clear the slips.", () => rpc.call("dispatch_ack", { all: true }))}>
            Clear all
          </button>
        )}
      </div>

      {error && <p role="alert" className="text-xs text-destructive">{error}</p>}

      {recent.length > 0 && (
        <div className="flex flex-col gap-0.5">
          <p className="px-1 text-xs font-medium text-muted-foreground">
            {visible.length > 0 ? "On the deck" : "Recent"}
            {state.snoozedCount > 0 ? ` · ${state.snoozedCount} snoozed` : ""}
          </p>
          <ul className="flex flex-col">
            {recent.map((slip) => {
              const done = slip.acknowledgedAt !== null;
              const content = (
                <>
                  <span className="dsp-lamp dsp-lamp-xs" data-kind={slip.kind} aria-hidden="true" />
                  <span className={`min-w-0 flex-1 truncate ${done ? "text-muted-foreground" : "text-foreground"}`}>{slip.title}</span>
                  <span className="shrink-0 text-xs tabular-nums text-muted-foreground">{relativeAge(slip.createdAt, now)}</span>
                </>
              );
              return (
                <li key={slip.id}>
                  {slip.threadId ? (
                    <button type="button" className="dsp-foot-btn flex w-full min-w-0 items-center gap-2 rounded-md px-1.5 py-1.5 text-left hover:bg-accent"
                      title={slip.threadTitle ? `Open ${slip.threadTitle}` : "Open thread"}
                      onClick={() => { if (slip.threadId) navigate.toThread(slip.threadId); }}>
                      {content}
                    </button>
                  ) : (
                    <div className="flex min-w-0 items-center gap-2 px-1.5 py-1.5">{content}</div>
                  )}
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </div>
  );
}

export default definePluginApp((app) => {
  app.slots.experimental_appOverlay({ id: "dispatch-overlay", component: Overlay });
  app.experimental_sidebarFooter.register({ kind: "disclosure", id: "dispatch", label: "Dispatch", icon: "BellDot", component: SidebarDispatch });
});
