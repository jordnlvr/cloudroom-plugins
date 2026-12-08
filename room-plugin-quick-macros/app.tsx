import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
} from "react";
import {
  definePluginApp,
  useComposer,
  useComposers,
  useRealtime,
  useRpc,
  type PluginComposerApi,
} from "@cloudroom-dev/plugin-sdk/app";
import {
  TRIGGER_PREFIX_OPTIONS,
  computeMacroDraftReplacement,
  detectTrailingTrigger,
  filterAndRankMacros,
  findKeywordRanges,
  normalizeKeywordInput,
  type DefaultAction,
  type InsertMode,
  type MacroItem,
  type MacroTone,
  type TriggerPrefix,
} from "./lib/macros.ts";
import type { rpcContract } from "./server.ts";

type OverlayMode = "closed" | "ribbon" | "deck";

type AnchorBox = {
  left: number;
  top: number;
  right: number;
  bottom: number;
  width: number;
};

type OverlayState = {
  mode: OverlayMode;
  composerKey: string | null;
  anchor: AnchorBox | null;
  startInCreateMode: boolean;
};

type StoreState = {
  macros: MacroItem[];
  prefix: string;
  showHoverRibbon: boolean;
  autoOpenOnTrigger: boolean;
  defaultAction: DefaultAction;
  insertMode: InsertMode;
  showAllSnippets: boolean;
  synced: boolean;
  loading: boolean;
  error: string | null;
  lastFetchedAt: number;
};

type ListPayload = {
  macros: MacroItem[];
  prefix: string;
  showHoverRibbon: boolean;
  autoOpenOnTrigger: boolean;
  defaultAction: DefaultAction;
  insertMode: InsertMode;
  showAllSnippets: boolean;
  synced: boolean;
  error: string | null;
};

let store: StoreState = {
  macros: [],
  prefix: "!",
  showHoverRibbon: true,
  autoOpenOnTrigger: true,
  defaultAction: "insert",
  insertMode: "expand",
  showAllSnippets: true,
  synced: false,
  loading: true,
  error: null,
  lastFetchedAt: 0,
};

let overlay: OverlayState = {
  mode: "closed",
  composerKey: null,
  anchor: null,
  startInCreateMode: false,
};

const storeListeners = new Set<() => void>();
const overlayListeners = new Set<() => void>();
const composerListeners = new Set<() => void>();
const anchorEls = new Map<string, HTMLElement>();
const liveComposers = new Map<string, PluginComposerApi>();
const dismissedTextByComposer = new Map<string, string>();
let composerRevision = 0;
let hoverCloseTimer: ReturnType<typeof setTimeout> | null = null;

const getComposerRevision = () => composerRevision;
const subscribeComposerRevision = (cb: () => void) => {
  composerListeners.add(cb);
  return () => {
    composerListeners.delete(cb);
  };
};
function notifyComposerUpdated() {
  composerRevision += 1;
  for (const l of composerListeners) l();
}

const getStoreSnapshot = () => store;
const subscribeStore = (cb: () => void) => {
  storeListeners.add(cb);
  return () => {
    storeListeners.delete(cb);
  };
};
function patchStore(patch: Partial<StoreState>) {
  store = { ...store, ...patch };
  for (const l of storeListeners) l();
}

const getOverlaySnapshot = () => overlay;
const subscribeOverlay = (cb: () => void) => {
  overlayListeners.add(cb);
  return () => {
    overlayListeners.delete(cb);
  };
};
function setOverlay(next: OverlayState) {
  overlay = next;
  for (const l of overlayListeners) l();
}

function findOwningComposerRoot(anchorEl: HTMLElement | null | undefined): Element | null {
  if (!anchorEl) return null;
  return (
    anchorEl.closest("[data-promptbox]") ??
    anchorEl.closest("[data-cloudroom-composer]") ??
    anchorEl.closest("form")
  );
}

function measureAnchor(composerKey: string): AnchorBox | null {
  const el = anchorEls.get(composerKey);
  if (!el || !el.isConnected) return null;
  const r = el.getBoundingClientRect();
  if (r.width === 0 && r.height === 0) return null;
  return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width };
}

function cancelHoverClose() {
  if (hoverCloseTimer) {
    clearTimeout(hoverCloseTimer);
    hoverCloseTimer = null;
  }
}

function openRibbonFor(composerKey: string) {
  if (!store.showHoverRibbon) return;
  cancelHoverClose();
  if (overlay.mode === "deck" && overlay.composerKey === composerKey) return;
  setOverlay({
    mode: "ribbon",
    composerKey,
    anchor: measureAnchor(composerKey),
    startInCreateMode: false,
  });
}

function scheduleRibbonClose(composerKey: string) {
  cancelHoverClose();
  hoverCloseTimer = setTimeout(() => {
    hoverCloseTimer = null;
    if (overlay.mode === "ribbon" && overlay.composerKey === composerKey) {
      setOverlay({ mode: "closed", composerKey: null, anchor: null, startInCreateMode: false });
    }
  }, 220);
}

function openDeckFor(composerKey: string, createNew = false) {
  cancelHoverClose();
  dismissedTextByComposer.delete(composerKey);
  setOverlay({
    mode: "deck",
    composerKey,
    anchor: measureAnchor(composerKey),
    startInCreateMode: createNew,
  });
}

function closeOverlay() {
  cancelHoverClose();
  if (overlay.mode === "closed") return;
  setOverlay({ mode: "closed", composerKey: null, anchor: null, startInCreateMode: false });
}

const monoFont: CSSProperties = {
  fontFamily: "ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace",
  fontVariantNumeric: "tabular-nums",
};

const keycapSurfaceStyle: CSSProperties = {
  ...monoFont,
  boxShadow: "inset 0 1px 0 rgba(255,255,255,0.12), 0 1.5px 0 rgba(0,0,0,0.26)",
};

const toneAccent: Record<MacroTone, { dot: string; label: string }> = {
  closeout: { dot: "#10b981", label: "Closeout" },
  ship: { dot: "#3b82f6", label: "Release" },
  design: { dot: "#8b5cf6", label: "Plan & UI" },
  audit: { dot: "#f59e0b", label: "Review" },
  plain: { dot: "#0ea5e9", label: "Summary" },
  auto: { dot: "#f97316", label: "Fix & Build" },
  custom: { dot: "#94a3b8", label: "Macro" },
};

function useMacroLibrary() {
  const rpc = useRpc<typeof rpcContract>();
  const state = useSyncExternalStore(subscribeStore, getStoreSnapshot, getStoreSnapshot);
  const inflight = useRef<Promise<void> | null>(null);

  const applyList = useCallback((result: ListPayload) => {
    patchStore({
      macros: result.macros,
      prefix: result.prefix,
      showHoverRibbon: result.showHoverRibbon,
      autoOpenOnTrigger: result.autoOpenOnTrigger,
      defaultAction: result.defaultAction,
      insertMode: result.insertMode,
      showAllSnippets: result.showAllSnippets,
      synced: result.synced,
      loading: false,
      error: result.error,
      lastFetchedAt: Date.now(),
    });
  }, []);

  const refresh = useCallback(
    async (force = false) => {
      const fresh = Date.now() - store.lastFetchedAt < 4000;
      if (!force && fresh && store.macros.length > 0) return;
      if (inflight.current) return inflight.current;
      const run = (async () => {
        try {
          const result = await rpc.call("macros_list");
          applyList(result);
        } catch (err) {
          patchStore({
            loading: false,
            error: err instanceof Error ? err.message : "Could not load snippets.",
            lastFetchedAt: Date.now(),
          });
        } finally {
          inflight.current = null;
        }
      })();
      inflight.current = run;
      return run;
    },
    [rpc, applyList],
  );

  useEffect(() => {
    void refresh(false);
  }, [refresh]);

  useRealtime("macros-changed", () => {
    void refresh(true);
  });

  const recordUse = useCallback(
    (id: string) => {
      void rpc.call("macros_record_use", { id }).catch(() => undefined);
    },
    [rpc],
  );

  const createMacro = useCallback(
    async (input: {
      name: string;
      keyword: string;
      text: string;
      description: string;
      pinned: boolean;
    }) => {
      const res = await rpc.call("macros_create", input);
      applyList(res.list);
      return res;
    },
    [rpc, applyList],
  );

  const updateMacro = useCallback(
    async (input: {
      id: string;
      name: string;
      keyword: string;
      text: string;
      description: string;
      pinned: boolean;
    }) => {
      const res = await rpc.call("macros_update", input);
      applyList(res.list);
      return res;
    },
    [rpc, applyList],
  );

  const setMacroDescription = useCallback(
    async (id: string, description: string) => {
      const res = await rpc.call("macros_set_description", { id, description });
      applyList(res.list);
      return res;
    },
    [rpc, applyList],
  );

  const togglePin = useCallback(
    async (id: string, pinned: boolean) => {
      const res = await rpc.call("macros_toggle_pin", { id, pinned });
      applyList(res.list);
      return res;
    },
    [rpc, applyList],
  );

  const deleteMacro = useCallback(
    async (id: string) => {
      const res = await rpc.call("macros_delete", { id });
      applyList(res.list);
      return res;
    },
    [rpc, applyList],
  );

  const installStarterPack = useCallback(async () => {
    const res = await rpc.call("macros_install_starter_pack");
    applyList(res.list);
    return res;
  }, [rpc, applyList]);

  const updateSettings = useCallback(
    async (patch: {
      triggerPrefix?: TriggerPrefix;
      showHoverRibbon?: boolean;
      autoOpenOnTrigger?: boolean;
      defaultAction?: DefaultAction;
      insertMode?: InsertMode;
      showAllSnippets?: boolean;
    }) => {
      const res = await rpc.call("macros_update_settings", patch);
      applyList(res.list);
      return res;
    },
    [rpc, applyList],
  );

  return {
    ...state,
    refresh,
    recordUse,
    createMacro,
    updateMacro,
    setMacroDescription,
    togglePin,
    deleteMacro,
    installStarterPack,
    updateSettings,
  };
}

function resolveClickSendNow(defaultAction: DefaultAction, modifierPressed: boolean): boolean {
  return defaultAction === "send" ? !modifierPressed : modifierPressed;
}

type CompatibleComposerApi = PluginComposerApi & {
  replace?: PluginComposerApi["replace"];
  updateText?: (updater: (current: string) => string) => void;
  setText?: (next: string) => void;
  experimental_submit?: PluginComposerApi["submit"];
};

function applyMacroDraftToComposer(
  composer: PluginComposerApi,
  macro: MacroItem,
  trigger: ReturnType<typeof detectTrailingTrigger>,
  modeToUse: InsertMode,
): boolean {
  const compat = composer as CompatibleComposerApi;
  if (typeof compat.replace === "function") {
    compat.replace((current) =>
      computeMacroDraftReplacement(current.text, current.mentions, macro, trigger, modeToUse),
    );
    return true;
  }
  if (typeof compat.updateText === "function") {
    compat.updateText((currentText) =>
      computeMacroDraftReplacement(currentText, [], macro, trigger, modeToUse).text,
    );
    return true;
  }
  if (typeof compat.setText === "function") {
    const next = computeMacroDraftReplacement(composer.text, [], macro, trigger, modeToUse);
    compat.setText(next.text);
    return true;
  }
  return false;
}

function executeMacro(
  composer: PluginComposerApi,
  macro: MacroItem,
  prefix: string,
  insertMode: InsertMode,
  options: { sendNow?: boolean; recordUse?: (id: string) => void } = {},
) {
  const liveComposer = liveComposers.get(composer.key) ?? composer;
  const trigger = detectTrailingTrigger(liveComposer.text, prefix);
  dismissedTextByComposer.delete(liveComposer.key);
  const modeToUse: InsertMode = options.sendNow ? "expand" : insertMode;

  let applied = false;
  try {
    applied = applyMacroDraftToComposer(liveComposer, macro, trigger, modeToUse);
  } catch (err) {
    console.warn("[quick-macros] Could not update composer draft:", err);
  }

  closeOverlay();
  if (!applied) {
    liveComposer.focus();
    return;
  }

  options.recordUse?.(macro.id);

  if (options.sendNow) {
    const compat = liveComposer as CompatibleComposerApi;
    const submitFn =
      typeof compat.submit === "function"
        ? compat.submit
        : typeof compat.experimental_submit === "function"
          ? compat.experimental_submit
          : null;
    if (submitFn) {
      window.setTimeout(() => {
        const current = liveComposers.get(liveComposer.key) ?? liveComposer;
        const currentCompat = current as CompatibleComposerApi;
        const activeSubmit =
          typeof currentCompat.submit === "function"
            ? currentCompat.submit
            : typeof currentCompat.experimental_submit === "function"
              ? currentCompat.experimental_submit
              : submitFn;
        void activeSubmit({ experimental_data: { macroId: macro.id, keyword: macro.keyword } }).catch(
          () => {
            current.focus();
          },
        );
      }, 24);
    } else {
      liveComposer.focus();
    }
  } else {
    liveComposer.focus();
  }
}

/**
 * Fixed-height toolbar button so hovering never shifts layout.
 * Anchors the viewport-level floating overlay directly above this button.
 */
function MacroToolbarAction() {
  const composer = useComposer();
  const { macros, prefix, showHoverRibbon, autoOpenOnTrigger, refresh } = useMacroLibrary();
  const ov = useSyncExternalStore(subscribeOverlay, getOverlaySnapshot, getOverlaySnapshot);
  const btnRef = useRef<HTMLButtonElement | null>(null);
  const prevTriggerRef = useRef<string | null>(null);

  const isActive = ov.mode !== "closed" && ov.composerKey === composer.key;
  const keywordCount = useMemo(() => macros.filter((m) => m.keyword).length, [macros]);

  liveComposers.set(composer.key, composer);

  useEffect(() => {
    const el = btnRef.current;
    if (el) anchorEls.set(composer.key, el);
    liveComposers.set(composer.key, composer);
    return () => {
      if (anchorEls.get(composer.key) === el) {
        anchorEls.delete(composer.key);
      }
      if (liveComposers.get(composer.key) === composer) {
        liveComposers.delete(composer.key);
      }
    };
  }, [composer]);

  useEffect(() => {
    if (overlay.mode !== "closed" && overlay.composerKey === composer.key) {
      notifyComposerUpdated();
    }
  }, [composer.key, composer.text]);

  useEffect(() => {
    if (!autoOpenOnTrigger) return;
    const match = detectTrailingTrigger(composer.text, prefix);
    const dismissed = dismissedTextByComposer.get(composer.key);

    if (match) {
      if (dismissed && dismissed === composer.text) return;
      if (dismissed && dismissed !== composer.text) {
        dismissedTextByComposer.delete(composer.key);
      }
      if (!(overlay.mode === "deck" && overlay.composerKey === composer.key)) {
        void refresh(false);
        openDeckFor(composer.key, false);
      }
      prevTriggerRef.current = match.raw;
    } else if (prevTriggerRef.current !== null) {
      prevTriggerRef.current = null;
      dismissedTextByComposer.delete(composer.key);
      if (overlay.mode === "deck" && overlay.composerKey === composer.key && !overlay.startInCreateMode) {
        closeOverlay();
      }
    }
  }, [composer.key, composer.text, prefix, autoOpenOnTrigger, refresh]);

  const handleToggle = () => {
    if (ov.mode === "deck" && ov.composerKey === composer.key) {
      dismissedTextByComposer.set(composer.key, composer.text);
      closeOverlay();
    } else {
      void refresh(true);
      openDeckFor(composer.key, false);
    }
  };

  return (
    <button
      ref={btnRef}
      type="button"
      onClick={handleToggle}
      onMouseEnter={() => {
        void refresh(false);
        if (showHoverRibbon) {
          openRibbonFor(composer.key);
        }
      }}
      onMouseLeave={() => {
        if (showHoverRibbon) {
          scheduleRibbonClose(composer.key);
        }
      }}
      aria-label="Quick Macros switchboard"
      aria-expanded={isActive}
      className={[
        "inline-flex h-7 shrink-0 items-center gap-1.5 rounded-md border px-2 text-xs font-medium transition-colors select-none",
        isActive
          ? "border-border bg-accent text-foreground"
          : "border-transparent bg-transparent text-muted-foreground hover:border-border/80 hover:bg-muted/70 hover:text-foreground",
      ].join(" ")}
    >
      <span
        style={keycapSurfaceStyle}
        className="inline-flex h-4 min-w-[17px] items-center justify-center rounded-[5px] border border-border bg-background px-1 text-[11px] font-bold leading-none text-foreground"
      >
        {prefix}
      </span>
      <span className="text-[11px] font-medium leading-none tracking-tight">Macros</span>
      {keywordCount > 0 && (
        <span
          style={monoFont}
          className="rounded-full bg-muted px-1 py-0.5 text-[9.5px] leading-none text-muted-foreground"
        >
          {keywordCount}
        </span>
      )}
    </button>
  );
}

type EditorDraft = {
  id: string | null;
  scope: "personal" | "team";
  keyword: string;
  name: string;
  description: string;
  text: string;
  pinned: boolean;
};

/**
 * Viewport-level floating overlay (`app.slots.experimental_appOverlay`):
 * - 0px layout shift on the composer or Macros toolbar button
 * - Never clipped by composer overflow containers
 * - 10px transparent hover bridge below the panel for flicker-free pointer transit
 */
function QuickMacrosOverlay() {
  const composers = useComposers();
  const ov = useSyncExternalStore(subscribeOverlay, getOverlaySnapshot, getOverlaySnapshot);
  const compRev = useSyncExternalStore(
    subscribeComposerRevision,
    getComposerRevision,
    getComposerRevision,
  );
  const {
    macros,
    prefix,
    defaultAction,
    insertMode,
    loading,
    error,
    refresh,
    recordUse,
    createMacro,
    updateMacro,
    setMacroDescription,
    togglePin,
    deleteMacro,
    installStarterPack,
  } = useMacroLibrary();

  const [selectedIndex, setSelectedIndex] = useState(0);
  const [hoveredMacroId, setHoveredMacroId] = useState<string | null>(null);
  const [manualSearch, setManualSearch] = useState("");
  const [onlyPinned, setOnlyPinned] = useState(false);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [editor, setEditor] = useState<EditorDraft | null>(null);
  const [saving, setSaving] = useState(false);
  const [installingStarter, setInstallingStarter] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [liveAnchor, setLiveAnchor] = useState<AnchorBox | null>(ov.anchor);
  const panelRef = useRef<HTMLDivElement | null>(null);

  const composer = useMemo(() => {
    void compRev;
    if (!ov.composerKey) return null;
    return liveComposers.get(ov.composerKey) ?? composers.find((c) => c.key === ov.composerKey) ?? null;
  }, [composers, ov.composerKey, compRev]);

  useEffect(() => {
    if (ov.mode === "closed" || !ov.composerKey) return;
    const syncPos = () => {
      const fresh = measureAnchor(ov.composerKey!);
      if (fresh) setLiveAnchor(fresh);
      else if (ov.anchor) setLiveAnchor(ov.anchor);
    };
    syncPos();
    window.addEventListener("resize", syncPos);
    return () => window.removeEventListener("resize", syncPos);
  }, [ov.mode, ov.composerKey, ov.anchor]);

  useEffect(() => {
    if (ov.mode === "deck") {
      void refresh(false);
      if (ov.startInCreateMode) {
        setFormError(null);
        setEditor({
          id: null,
          scope: "personal",
          keyword: prefix,
          name: "",
          description: "",
          text: "",
          pinned: true,
        });
      }
    } else {
      setEditor(null);
      setFormError(null);
      setConfirmDeleteId(null);
      setManualSearch("");
    }
  }, [ov.mode, ov.startInCreateMode, prefix, refresh]);

  useEffect(() => {
    if (ov.mode !== "deck") return;
    const onPointerDown = (event: MouseEvent) => {
      const target = event.target as Node | null;
      if (!target) return;
      if (panelRef.current?.contains(target)) return;
      const anchorEl = ov.composerKey ? anchorEls.get(ov.composerKey) : null;
      if (anchorEl?.contains(target)) return;
      const ownerComposerRoot = findOwningComposerRoot(anchorEl);
      if (ownerComposerRoot?.contains(target)) return;
      closeOverlay();
    };
    window.addEventListener("mousedown", onPointerDown, true);
    return () => window.removeEventListener("mousedown", onPointerDown, true);
  }, [ov.mode, ov.composerKey]);

  const trigger = useMemo(
    () => (composer ? detectTrailingTrigger(composer.text, prefix) : null),
    [composer, prefix],
  );
  const activeQuery = trigger ? trigger.query : manualSearch;

  const filtered = useMemo(
    () => filterAndRankMacros(macros, activeQuery, prefix, onlyPinned),
    [macros, activeQuery, prefix, onlyPinned],
  );

  const keywordMacros = useMemo(() => macros.filter((m) => m.keyword), [macros]);
  const quickChips = useMemo(() => keywordMacros.slice(0, 8), [keywordMacros]);
  const hoveredRibbonMacro = useMemo(
    () => quickChips.find((m) => m.id === hoveredMacroId) ?? quickChips[0] ?? null,
    [quickChips, hoveredMacroId],
  );

  useEffect(() => {
    setSelectedIndex((idx) => (filtered.length === 0 ? 0 : Math.min(idx, filtered.length - 1)));
  }, [filtered.length]);

  useEffect(() => {
    setSelectedIndex(0);
    setConfirmDeleteId(null);
  }, [activeQuery, onlyPinned]);

  const dismissDeck = useCallback(
    (rememberDismiss: boolean) => {
      if (rememberDismiss && composer) {
        dismissedTextByComposer.set(composer.key, composer.text);
      }
      setEditor(null);
      closeOverlay();
      composer?.focus();
    },
    [composer],
  );

  useEffect(() => {
    if (ov.mode !== "deck" || !composer) return;

    if (editor) {
      const onEditorEsc = (event: KeyboardEvent) => {
        if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          setEditor(null);
          setFormError(null);
        }
      };
      window.addEventListener("keydown", onEditorEsc, true);
      return () => window.removeEventListener("keydown", onEditorEsc, true);
    }

    const onKeyDown = (event: KeyboardEvent) => {
      if (event.isComposing || event.keyCode === 229) return;
      if (event.key === "Escape") {
        event.preventDefault();
        event.stopPropagation();
        dismissDeck(true);
        return;
      }
      if (filtered.length === 0) return;

      const targetEl = event.target instanceof Element ? event.target : null;
      const anchorEl = ov.composerKey ? anchorEls.get(ov.composerKey) : null;
      const ownerComposerRoot = findOwningComposerRoot(anchorEl);
      const inOwningComposer = Boolean(
        targetEl &&
          ownerComposerRoot &&
          ownerComposerRoot.contains(targetEl) &&
          targetEl.closest("[data-cloudroom-composer], [data-promptbox]"),
      );
      const inSearch = Boolean(
        targetEl && panelRef.current?.contains(targetEl) && targetEl.closest("[data-qm-search]"),
      );
      const onInteractiveButton = Boolean(targetEl?.closest("button, a, [role='button']"));
      if (!inOwningComposer && !inSearch) return;
      if (onInteractiveButton) return;

      if (event.key === "ArrowDown") {
        event.preventDefault();
        event.stopPropagation();
        setSelectedIndex((i) => (i + 1) % filtered.length);
      } else if (event.key === "ArrowUp") {
        event.preventDefault();
        event.stopPropagation();
        setSelectedIndex((i) => (i - 1 + filtered.length) % filtered.length);
      } else if ((event.key === "Enter" && !event.shiftKey) || (event.key === "Tab" && !event.shiftKey)) {
        const chosen = filtered[selectedIndex] ?? filtered[0];
        if (!chosen) return;
        event.preventDefault();
        event.stopPropagation();
        const sendNow =
          event.key === "Tab"
            ? false
            : event.ctrlKey || event.metaKey
              ? true
              : defaultAction === "send";
        executeMacro(composer, chosen, prefix, insertMode, { sendNow, recordUse });
      }
    };

    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [
    ov.mode,
    editor,
    filtered,
    selectedIndex,
    composer,
    prefix,
    defaultAction,
    insertMode,
    dismissDeck,
    recordUse,
  ]);

  const handleSaveEditor = async () => {
    if (!editor || saving) return;
    if (editor.scope === "team" && editor.id) {
      setSaving(true);
      setFormError(null);
      try {
        const res = await setMacroDescription(editor.id, editor.description);
        if (!res.ok) setFormError(res.error ?? "Could not save description.");
        else setEditor(null);
      } catch (err) {
        setFormError(err instanceof Error ? err.message : "Could not save description.");
      } finally {
        setSaving(false);
      }
      return;
    }

    const cleanName = editor.name.trim();
    const cleanText = editor.text.trim();
    const cleanKw = normalizeKeywordInput(editor.keyword, prefix);
    if (!cleanName) {
      setFormError("Give this macro a short title.");
      return;
    }
    if (!cleanText) {
      setFormError("Enter the prompt text this macro should insert.");
      return;
    }
    setSaving(true);
    setFormError(null);
    try {
      const res = editor.id
        ? await updateMacro({
            id: editor.id,
            name: cleanName,
            keyword: cleanKw,
            text: cleanText,
            description: editor.description,
            pinned: editor.pinned,
          })
        : await createMacro({
            name: cleanName,
            keyword: cleanKw,
            text: cleanText,
            description: editor.description,
            pinned: editor.pinned,
          });
      if (!res.ok) {
        setFormError(res.error ?? "Could not save macro.");
      } else {
        setEditor(null);
        setFormError(null);
      }
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "Could not save macro.");
    } finally {
      setSaving(false);
    }
  };

  const handleLoadStarterPack = async () => {
    if (installingStarter) return;
    setInstallingStarter(true);
    try {
      await installStarterPack();
    } finally {
      setInstallingStarter(false);
    }
  };

  if (ov.mode === "closed" || !composer) return null;

  const vw = typeof window !== "undefined" ? window.innerWidth : 1280;
  const vh = typeof window !== "undefined" ? window.innerHeight : 800;
  const panelWidth = ov.mode === "ribbon" ? Math.min(450, vw - 24) : Math.min(550, vw - 24);
  const rawLeft = liveAnchor ? liveAnchor.left - 8 : Math.round((vw - panelWidth) / 2);
  const clampedLeft = Math.max(12, Math.min(rawLeft, vw - panelWidth - 12));
  const bottomOffset = liveAnchor ? Math.max(12, vh - liveAnchor.top) : 96;

  // Fixed above the Macros button with a 10px transparent hover bridge below for smooth cursor movement.
  const wrapperStyle: CSSProperties = {
    position: "fixed",
    left: `${clampedLeft}px`,
    bottom: `${bottomOffset}px`,
    width: `${panelWidth}px`,
    paddingBottom: "10px",
    pointerEvents: "auto",
    zIndex: 60,
  };

  const defaultIsSend = defaultAction === "send";

  // MODE 1: Hover Quick-Fire Ribbon with instant hover definitions
  if (ov.mode === "ribbon") {
    return (
      <div
        ref={panelRef}
        style={wrapperStyle}
        onMouseEnter={cancelHoverClose}
        onMouseLeave={() => scheduleRibbonClose(composer.key)}
      >
        <div
          role="dialog"
          aria-label="Quick-Fire Macros"
          className="w-full overflow-hidden rounded-xl border border-border bg-popover text-popover-foreground shadow-2xl"
        >
          <div className="flex items-center justify-between gap-2 border-b border-border/60 bg-muted/45 px-3 py-1.5">
            <span className="text-[10.5px] font-semibold uppercase tracking-wider text-muted-foreground">
              Quick-Fire Macros
            </span>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => openDeckFor(composer.key, false)}
                className="rounded border border-border bg-background px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground hover:bg-accent hover:text-foreground"
              >
                Full Deck
              </button>
              <button
                type="button"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => openDeckFor(composer.key, true)}
                className="rounded border border-border bg-background px-1.5 py-0.5 text-[10px] font-semibold text-foreground hover:bg-accent"
              >
                + New
              </button>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-1.5 px-3 py-2.5">
            {quickChips.length === 0 ? (
              <div className="flex w-full items-center justify-between gap-2">
                <span className="text-xs text-muted-foreground">
                  {loading ? "Loading snippets…" : `No ${prefix} macros yet.`}
                </span>
                {!loading && (
                  <button
                    type="button"
                    disabled={installingStarter}
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => void handleLoadStarterPack()}
                    className="shrink-0 rounded-md bg-primary px-2.5 py-1 text-[11px] font-semibold text-primary-foreground transition-opacity hover:opacity-90 disabled:opacity-50"
                  >
                    {installingStarter ? "Loading…" : "Load Starter Pack"}
                  </button>
                )}
              </div>
            ) : (
              quickChips.map((macro) => {
                const accent = toneAccent[macro.tone];
                const isFocused = hoveredRibbonMacro?.id === macro.id;
                return (
                  <button
                    key={macro.id}
                    type="button"
                    onMouseEnter={() => setHoveredMacroId(macro.id)}
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={(e) =>
                      executeMacro(composer, macro, prefix, insertMode, {
                        sendNow: resolveClickSendNow(defaultAction, e.shiftKey || e.ctrlKey || e.metaKey),
                        recordUse,
                      })
                    }
                    style={keycapSurfaceStyle}
                    className={[
                      "inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1 text-[11.5px] font-semibold transition-colors",
                      isFocused
                        ? "border-foreground/40 bg-accent text-foreground"
                        : "border-border bg-background text-foreground hover:border-foreground/25 hover:bg-muted/60",
                    ].join(" ")}
                  >
                    <span
                      className="h-1.5 w-1.5 shrink-0 rounded-full"
                      style={{ backgroundColor: accent.dot }}
                    />
                    <span>{macro.keyword}</span>
                  </button>
                );
              })
            )}
          </div>

          {hoveredRibbonMacro && (
            <div className="border-t border-border/60 bg-muted/35 px-3 py-2">
              <div className="mb-1 flex items-center justify-between gap-2">
                <div className="flex min-w-0 items-center gap-1.5">
                  <span className="truncate text-xs font-semibold text-foreground">
                    {hoveredRibbonMacro.name}
                  </span>
                  <span className="rounded bg-background/80 px-1.5 py-0.5 text-[9.5px] font-medium text-muted-foreground">
                    {toneAccent[hoveredRibbonMacro.tone].label}
                  </span>
                </div>
                <button
                  type="button"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() =>
                    executeMacro(composer, hoveredRibbonMacro, prefix, insertMode, {
                      sendNow: !defaultIsSend,
                      recordUse,
                    })
                  }
                  className="shrink-0 rounded-md bg-foreground px-2 py-0.5 text-[10.5px] font-semibold text-background transition-opacity hover:opacity-85"
                >
                  {defaultIsSend ? "Insert" : "Send ▶"}
                </button>
              </div>
              <p className="text-[11.5px] leading-snug text-foreground/85">
                {hoveredRibbonMacro.definition}
              </p>
              <div className="mt-1 flex items-center justify-between text-[10px] text-muted-foreground">
                <span>
                  {defaultIsSend
                    ? "Click chip to send now · Shift+Click or Insert to draft"
                    : "Click chip to insert · Shift+Click or Send ▶ to fire now"}
                </span>
              </div>
            </div>
          )}
        </div>
      </div>
    );
  }

  // MODE 2: Full Studio Command Deck
  const activeMacro = filtered[selectedIndex] ?? filtered[0] ?? null;
  const pinnedCount = macros.filter((m) => m.pinned).length;
  const isTeamEdit = Boolean(editor && editor.scope === "team");

  return (
    <div ref={panelRef} style={wrapperStyle}>
      <div
        role="dialog"
        aria-label="Quick Macros Studio Switchboard"
        className="flex w-full flex-col overflow-hidden rounded-xl border border-border bg-popover text-popover-foreground shadow-2xl"
      >
        {/* Header */}
        <div className="flex items-center justify-between gap-2 border-b border-border/70 bg-muted/45 px-3 py-2">
          <div className="flex items-center gap-2">
            <span
              style={keycapSurfaceStyle}
              className="inline-flex h-5 min-w-[20px] items-center justify-center rounded-[5px] border border-border bg-background px-1.5 text-xs font-bold text-foreground"
            >
              {prefix}
            </span>
            <span className="text-xs font-semibold tracking-tight text-foreground">
              {editor
                ? editor.id
                  ? isTeamEdit
                    ? "Edit Hover Description"
                    : "Edit Macro"
                  : "New Macro"
                : "Quick Macros"}
            </span>
            {!editor && trigger && (
              <span
                style={monoFont}
                className="rounded-md border border-border bg-background px-1.5 py-0.5 text-[11px] font-semibold text-foreground"
              >
                {trigger.raw}
              </span>
            )}
          </div>

          <div className="flex items-center gap-1.5">
            {!editor ? (
              <>
                {pinnedCount > 0 && (
                  <div className="inline-flex rounded-md border border-border/80 bg-background/70 p-0.5 text-[10px]">
                    <button
                      type="button"
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => setOnlyPinned(false)}
                      className={[
                        "rounded px-1.5 py-0.5 font-medium transition-colors",
                        !onlyPinned ? "bg-accent text-foreground" : "text-muted-foreground hover:text-foreground",
                      ].join(" ")}
                    >
                      All ({macros.length})
                    </button>
                    <button
                      type="button"
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => setOnlyPinned(true)}
                      className={[
                        "rounded px-1.5 py-0.5 font-medium transition-colors",
                        onlyPinned ? "bg-accent text-foreground" : "text-muted-foreground hover:text-foreground",
                      ].join(" ")}
                    >
                      ★ {pinnedCount}
                    </button>
                  </div>
                )}
                <button
                  type="button"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => {
                    setFormError(null);
                    setEditor({
                      id: null,
                      scope: "personal",
                      keyword: prefix,
                      name: "",
                      description: "",
                      text: "",
                      pinned: true,
                    });
                  }}
                  className="rounded-md border border-border bg-background px-2 py-0.5 text-[11px] font-semibold text-foreground transition-colors hover:bg-accent"
                >
                  + New
                </button>
              </>
            ) : (
              <button
                type="button"
                onClick={() => {
                  setEditor(null);
                  setFormError(null);
                }}
                className="rounded-md px-2 py-0.5 text-[11px] font-medium text-muted-foreground hover:bg-accent hover:text-foreground"
              >
                Back
              </button>
            )}
            <button
              type="button"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => dismissDeck(true)}
              aria-label="Close Quick Macros"
              title="Close (Esc)"
              className="rounded-md px-1.5 py-0.5 text-xs font-medium text-muted-foreground hover:bg-accent hover:text-foreground"
            >
              ✕
            </button>
          </div>
        </div>

        {/* Inline Create / Edit Sheet */}
        {editor ? (
          <div className="flex flex-col gap-2.5 p-3">
            {!isTeamEdit ? (
              <>
                <div className="grid grid-cols-[135px_1fr] gap-2">
                  <div>
                    <label className="mb-1 block text-[10.5px] font-medium text-muted-foreground">
                      Trigger keyword
                    </label>
                    <input
                      type="text"
                      value={editor.keyword}
                      onChange={(e) => setEditor({ ...editor, keyword: e.target.value })}
                      placeholder={`${prefix}review`}
                      style={monoFont}
                      autoFocus
                      className="w-full rounded-lg border border-border bg-background px-2.5 py-1.5 text-xs font-semibold text-foreground placeholder:text-muted-foreground focus:border-foreground/40 focus:outline-none"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-[10.5px] font-medium text-muted-foreground">
                      Short label
                    </label>
                    <input
                      type="text"
                      value={editor.name}
                      onChange={(e) => setEditor({ ...editor, name: e.target.value })}
                      placeholder="Code Review"
                      className="w-full rounded-lg border border-border bg-background px-2.5 py-1.5 text-xs text-foreground placeholder:text-muted-foreground focus:border-foreground/40 focus:outline-none"
                    />
                  </div>
                </div>

                <div>
                  <div className="mb-1 flex items-center justify-between">
                    <label className="text-[10.5px] font-medium text-muted-foreground">
                      Hover description (optional)
                    </label>
                    <span style={monoFont} className="text-[10px] text-muted-foreground">
                      {editor.description.length}/180
                    </span>
                  </div>
                  <input
                    type="text"
                    maxLength={180}
                    value={editor.description}
                    onChange={(e) => setEditor({ ...editor, description: e.target.value })}
                    placeholder="Short 1-line summary shown on hover (auto-summarized if blank)"
                    className="w-full rounded-lg border border-border bg-background px-2.5 py-1.5 text-xs text-foreground placeholder:text-muted-foreground focus:border-foreground/40 focus:outline-none"
                  />
                </div>

                <div>
                  <div className="mb-1 flex items-center justify-between">
                    <label className="text-[10.5px] font-medium text-muted-foreground">
                      Prompt instructions
                    </label>
                    <span style={monoFont} className="text-[10px] text-muted-foreground">
                      {editor.text.length} chars
                    </span>
                  </div>
                  <textarea
                    rows={4}
                    value={editor.text}
                    onChange={(e) => setEditor({ ...editor, text: e.target.value })}
                    placeholder="Write the exact instructions this macro should insert into your chat..."
                    className="w-full resize-none rounded-lg border border-border bg-background px-2.5 py-2 text-xs leading-relaxed text-foreground placeholder:text-muted-foreground focus:border-foreground/40 focus:outline-none"
                  />
                </div>
              </>
            ) : (
              <div>
                <p className="mb-2 text-[11px] text-muted-foreground">
                  Team snippet <span className="font-semibold text-foreground">{editor.name}</span> is managed by your organization. You can set a personal hover description below.
                </p>
                <div className="mb-1 flex items-center justify-between">
                  <label className="text-[10.5px] font-medium text-muted-foreground">
                    Custom hover description
                  </label>
                  <span style={monoFont} className="text-[10px] text-muted-foreground">
                    {editor.description.length}/180
                  </span>
                </div>
                <input
                  type="text"
                  maxLength={180}
                  autoFocus
                  value={editor.description}
                  onChange={(e) => setEditor({ ...editor, description: e.target.value })}
                  placeholder="Leave blank to use auto-summary"
                  className="w-full rounded-lg border border-border bg-background px-2.5 py-1.5 text-xs text-foreground placeholder:text-muted-foreground focus:border-foreground/40 focus:outline-none"
                />
              </div>
            )}

            {formError && (
              <p className="text-[11px] font-medium text-destructive">{formError}</p>
            )}

            <div className="flex items-center justify-between pt-0.5">
              {!isTeamEdit ? (
                <label className="inline-flex cursor-pointer items-center gap-1.5 text-xs text-muted-foreground select-none">
                  <input
                    type="checkbox"
                    checked={editor.pinned}
                    onChange={(e) => setEditor({ ...editor, pinned: e.target.checked })}
                    className="h-3.5 w-3.5 rounded border-border"
                  />
                  <span>Pin to top &amp; hover ribbon (★)</span>
                </label>
              ) : (
                <span />
              )}
              <div className="flex items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => {
                    setEditor(null);
                    setFormError(null);
                  }}
                  className="rounded-lg border border-border px-2.5 py-1 text-xs font-medium text-muted-foreground hover:bg-muted hover:text-foreground"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => void handleSaveEditor()}
                  className="rounded-lg bg-foreground px-3 py-1 text-xs font-semibold text-background transition-opacity hover:opacity-90 disabled:opacity-50"
                >
                  {saving ? "Saving…" : editor.id ? "Save Changes" : "Create Macro"}
                </button>
              </div>
            </div>
          </div>
        ) : (
          <>
            {!trigger && (
              <div className="flex items-center gap-2 border-b border-border/60 px-3 py-1.5">
                <input
                  type="text"
                  data-qm-search="true"
                  value={manualSearch}
                  onChange={(e) => setManualSearch(e.target.value)}
                  placeholder={`Filter macros by keyword, title, or note (or type ${prefix} in chat)…`}
                  className="w-full bg-transparent text-xs text-foreground placeholder:text-muted-foreground focus:outline-none"
                />
                <button
                  type="button"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => void refresh(true)}
                  className="shrink-0 rounded px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground hover:bg-accent hover:text-foreground"
                  title="Refresh live Cloudroom snippets"
                >
                  Sync
                </button>
              </div>
            )}

            <div className="max-h-64 overflow-y-auto p-1.5">
              {loading && macros.length === 0 ? (
                <div className="px-3 py-5 text-center text-xs text-muted-foreground">
                  Loading your Cloudroom snippets…
                </div>
              ) : filtered.length === 0 ? (
                <div className="flex flex-col items-center gap-2.5 px-3 py-5 text-center">
                  <span className="text-xs text-muted-foreground">
                    {error
                      ? error
                      : activeQuery
                        ? `No macros match "${activeQuery}".`
                        : `No ${prefix} macros yet. Load the Starter Pack or create your own.`}
                  </span>
                  <div className="flex flex-wrap items-center justify-center gap-2">
                    {!activeQuery && keywordMacros.length === 0 && (
                      <button
                        type="button"
                        disabled={installingStarter}
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => void handleLoadStarterPack()}
                        className="rounded-md bg-primary px-2.5 py-1 text-[11px] font-semibold text-primary-foreground transition-opacity hover:opacity-90 disabled:opacity-50"
                      >
                        {installingStarter
                          ? "Installing Starter Pack…"
                          : `Load Starter Pack (${prefix}review, ${prefix}ship, ${prefix}plain, ${prefix}plan, ${prefix}fix)`}
                      </button>
                    )}
                    {activeQuery && (
                      <button
                        type="button"
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() =>
                          setEditor({
                            id: null,
                            scope: "personal",
                            keyword: normalizeKeywordInput(activeQuery, prefix),
                            name: "",
                            description: "",
                            text: "",
                            pinned: true,
                          })
                        }
                        className="rounded-md border border-border bg-background px-2.5 py-1 text-[11px] font-semibold text-foreground hover:bg-accent"
                      >
                        + Create {normalizeKeywordInput(activeQuery, prefix)}
                      </button>
                    )}
                  </div>
                </div>
              ) : (
                <div className="flex flex-col gap-0.5">
                  {filtered.map((macro, index) => {
                    const active = index === selectedIndex;
                    const accent = toneAccent[macro.tone];
                    const confirmingDelete = confirmDeleteId === macro.id;
                    return (
                      <div
                        key={macro.id}
                        onMouseEnter={() => setSelectedIndex(index)}
                        className={[
                          "group flex items-center gap-2 rounded-lg px-2 py-1.5 transition-colors",
                          active ? "bg-accent text-accent-foreground" : "hover:bg-muted/65",
                        ].join(" ")}
                      >
                        <button
                          type="button"
                          onMouseDown={(e) => e.preventDefault()}
                          onClick={(e) =>
                            executeMacro(composer, macro, prefix, insertMode, {
                              sendNow: resolveClickSendNow(
                                defaultAction,
                                e.ctrlKey || e.metaKey || e.shiftKey,
                              ),
                              recordUse,
                            })
                          }
                          className="flex min-w-0 flex-1 items-start gap-2.5 text-left"
                        >
                          <div className="shrink-0 pt-0.5">
                            {macro.keyword ? (
                              <span
                                style={keycapSurfaceStyle}
                                className={[
                                  "inline-flex items-center gap-1.5 rounded-md border px-2 py-0.5 text-[11.5px] font-semibold leading-none",
                                  active
                                    ? "border-foreground/30 bg-background text-foreground"
                                    : "border-border bg-background/85 text-foreground",
                                ].join(" ")}
                              >
                                <span
                                  className="h-1.5 w-1.5 rounded-full"
                                  style={{ backgroundColor: accent.dot }}
                                />
                                <span>{macro.keyword}</span>
                              </span>
                            ) : (
                              <span className="inline-flex items-center rounded-md border border-dashed border-border px-1.5 py-0.5 text-[10px] text-muted-foreground">
                                snippet
                              </span>
                            )}
                          </div>

                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-1.5">
                              <span className="truncate text-xs font-semibold text-foreground">
                                {macro.name}
                              </span>
                              {macro.pinned && (
                                <span className="text-[10px] text-muted-foreground" title="Pinned">
                                  ★
                                </span>
                              )}
                              {macro.scope === "team" && (
                                <span className="rounded bg-muted px-1 py-0.5 text-[9px] font-medium text-muted-foreground">
                                  Team
                                </span>
                              )}
                              {macro.useCount > 0 && (
                                <span
                                  style={monoFont}
                                  className="rounded bg-muted px-1 py-0.5 text-[9.5px] leading-none text-muted-foreground"
                                >
                                  {macro.useCount}×
                                </span>
                              )}
                            </div>
                            <p className="mt-0.5 line-clamp-1 text-[11px] text-muted-foreground">
                              {macro.definition}
                            </p>
                          </div>
                        </button>

                        <div
                          className={[
                            "flex shrink-0 items-center gap-1 transition-opacity",
                            active || confirmingDelete ? "opacity-100" : "opacity-0 group-hover:opacity-100",
                          ].join(" ")}
                        >
                          <button
                            type="button"
                            onMouseDown={(e) => e.preventDefault()}
                            onClick={() =>
                              executeMacro(composer, macro, prefix, insertMode, {
                                sendNow: !defaultIsSend,
                                recordUse,
                              })
                            }
                            title={
                              defaultIsSend
                                ? "Insert into draft without sending (Tab)"
                                : "Insert & send immediately (Ctrl+Enter)"
                            }
                            className="rounded-md bg-foreground px-2 py-1 text-[10.5px] font-semibold leading-none text-background transition-opacity hover:opacity-85"
                          >
                            {defaultIsSend ? "Insert" : "Send ▶"}
                          </button>
                          {macro.scope === "personal" && (
                            <button
                              type="button"
                              onMouseDown={(e) => e.preventDefault()}
                              onClick={() => void togglePin(macro.id, !macro.pinned)}
                              title={macro.pinned ? "Unpin" : "Pin to top"}
                              className="rounded p-1 text-[11px] leading-none text-muted-foreground hover:bg-background hover:text-foreground"
                            >
                              {macro.pinned ? "★" : "☆"}
                            </button>
                          )}
                          <button
                            type="button"
                            onMouseDown={(e) => e.preventDefault()}
                            onClick={() => {
                              setFormError(null);
                              setEditor({
                                id: macro.id,
                                scope: macro.scope,
                                keyword: macro.keyword,
                                name: macro.name,
                                description: macro.description,
                                text: macro.text,
                                pinned: macro.pinned,
                              });
                            }}
                            title={macro.scope === "team" ? "Edit hover description" : "Edit macro"}
                            className="rounded p-1 text-[11px] leading-none text-muted-foreground hover:bg-background hover:text-foreground"
                          >
                            ✎
                          </button>
                          {macro.scope === "personal" &&
                            (confirmingDelete ? (
                              <button
                                type="button"
                                onMouseDown={(e) => e.preventDefault()}
                                onClick={() => {
                                  setConfirmDeleteId(null);
                                  void deleteMacro(macro.id);
                                }}
                                className="rounded bg-destructive px-1.5 py-0.5 text-[10px] font-semibold text-destructive-foreground"
                              >
                                Delete?
                              </button>
                            ) : (
                              <button
                                type="button"
                                onMouseDown={(e) => e.preventDefault()}
                                onClick={() => setConfirmDeleteId(macro.id)}
                                title="Delete macro"
                                className="rounded p-1 text-[11px] leading-none text-muted-foreground hover:bg-background hover:text-destructive"
                              >
                                ✕
                              </button>
                            ))}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            {!activeQuery && keywordMacros.length === 0 && filtered.length > 0 && (
              <div className="flex items-center justify-between gap-2 border-t border-border/60 bg-muted/30 px-3 py-1.5">
                <span className="text-[11px] text-muted-foreground">
                  No keyword macros yet — add 5 ready-to-use starters.
                </span>
                <button
                  type="button"
                  disabled={installingStarter}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => void handleLoadStarterPack()}
                  className="shrink-0 rounded-md bg-primary px-2 py-0.5 text-[10.5px] font-semibold text-primary-foreground hover:opacity-90 disabled:opacity-50"
                >
                  {installingStarter ? "Loading…" : "Load Starter Pack"}
                </button>
              </div>
            )}

            {/* Live Prompt Preview Plate */}
            {activeMacro && (
              <div className="border-t border-border/70 bg-muted/35 px-3 py-2">
                <div className="mb-1 flex items-center justify-between gap-2 text-[10px] text-muted-foreground">
                  <span className="truncate font-medium text-foreground/85">
                    {defaultIsSend
                      ? "Enter sends immediately · Tab inserts into draft"
                      : "Enter inserts into draft · Ctrl+Enter sends immediately"}
                  </span>
                  <div className="flex shrink-0 items-center gap-1">
                    <span style={monoFont} className="rounded border border-border/80 bg-background/80 px-1 py-0.5">
                      ↑↓
                    </span>
                    <span style={monoFont} className="rounded border border-border/80 bg-background/80 px-1 py-0.5">
                      {defaultIsSend ? "↵ Send" : "↵ Insert"}
                    </span>
                    <span style={monoFont} className="rounded border border-border/80 bg-background/80 px-1 py-0.5">
                      {defaultIsSend ? "Tab Draft" : "⌃↵ Send"}
                    </span>
                    <span style={monoFont} className="rounded border border-border/80 bg-background/80 px-1 py-0.5">
                      Esc
                    </span>
                  </div>
                </div>
                <p className="line-clamp-2 text-[11px] leading-snug text-muted-foreground">
                  {activeMacro.text}
                </p>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}

/**
 * First-class Settings section (`app.slots.settingsSection`) for managing macros,
 * custom hover descriptions, Starter Pack, and composer behavior inside Cloudroom Settings.
 */
function QuickMacrosSettingsSection() {
  const {
    macros,
    prefix,
    showHoverRibbon,
    autoOpenOnTrigger,
    defaultAction,
    insertMode,
    showAllSnippets,
    synced,
    loading,
    error,
    refresh,
    createMacro,
    updateMacro,
    setMacroDescription,
    togglePin,
    deleteMacro,
    installStarterPack,
    updateSettings,
  } = useMacroLibrary();

  const [search, setSearch] = useState("");
  const [onlyPinned, setOnlyPinned] = useState(false);
  const [editor, setEditor] = useState<EditorDraft | null>(null);
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [savingSettings, setSavingSettings] = useState(false);
  const [installingStarter, setInstallingStarter] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [formError, setFormError] = useState<string | null>(null);

  const filtered = useMemo(
    () => filterAndRankMacros(macros, search, prefix, onlyPinned),
    [macros, search, prefix, onlyPinned],
  );
  const pinnedCount = useMemo(() => macros.filter((m) => m.pinned).length, [macros]);

  const applySettingPatch = async (patch: Parameters<typeof updateSettings>[0]) => {
    setSavingSettings(true);
    setNotice(null);
    try {
      const res = await updateSettings(patch);
      if (!res.ok && res.error) setNotice(res.error);
    } finally {
      setSavingSettings(false);
    }
  };

  const handleInstallStarterPack = async () => {
    if (installingStarter) return;
    setInstallingStarter(true);
    setNotice(null);
    try {
      const res = await installStarterPack();
      if (!res.ok) {
        setNotice(res.error ?? "Could not install Starter Pack.");
      } else if (res.createdCount > 0 && res.skippedCount > 0) {
        setNotice(
          `Added ${res.createdCount} starter macros (${res.createdKeywords.join(", ")}) and kept ${res.skippedCount} existing.`,
        );
      } else if (res.createdCount > 0) {
        setNotice(`Added ${res.createdCount} starter macros: ${res.createdKeywords.join(", ")}.`);
      } else {
        setNotice("All 5 Starter Pack macros already exist — nothing overwritten.");
      }
    } finally {
      setInstallingStarter(false);
    }
  };

  const handleSaveEditor = async () => {
    if (!editor || saving) return;
    if (editor.scope === "team" && editor.id) {
      setSaving(true);
      setFormError(null);
      try {
        const res = await setMacroDescription(editor.id, editor.description);
        if (!res.ok) setFormError(res.error ?? "Could not save description.");
        else {
          setEditor(null);
          setNotice("Saved custom hover description.");
        }
      } finally {
        setSaving(false);
      }
      return;
    }

    const cleanName = editor.name.trim();
    const cleanText = editor.text.trim();
    const cleanKw = normalizeKeywordInput(editor.keyword, prefix);
    if (!cleanName) {
      setFormError("Give this macro a short title.");
      return;
    }
    if (!cleanText) {
      setFormError("Enter the prompt text this macro should insert.");
      return;
    }
    setSaving(true);
    setFormError(null);
    try {
      const res = editor.id
        ? await updateMacro({
            id: editor.id,
            name: cleanName,
            keyword: cleanKw,
            text: cleanText,
            description: editor.description,
            pinned: editor.pinned,
          })
        : await createMacro({
            name: cleanName,
            keyword: cleanKw,
            text: cleanText,
            description: editor.description,
            pinned: editor.pinned,
          });
      if (!res.ok) {
        setFormError(res.error ?? "Could not save macro.");
      } else {
        setEditor(null);
        setNotice(editor.id ? `Updated ${cleanKw || cleanName}.` : `Created ${cleanKw || cleanName}.`);
      }
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="flex flex-col gap-4">
      {/* Quick Preferences Strip */}
      <div className="rounded-xl border border-border bg-card p-4 text-card-foreground">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-sm font-semibold text-foreground">Composer Behavior</h3>
            <p className="text-xs text-muted-foreground">
              Choose your trigger prefix, hover ribbon, autocomplete, and click/Enter default.
            </p>
          </div>
          <span className="rounded-full border border-border bg-muted/60 px-2 py-0.5 text-[11px] text-muted-foreground">
            {synced ? "Cloudroom Snippets synced" : "Local Snippets"}
          </span>
        </div>

        <div className="grid gap-3 md:grid-cols-3">
          {/* Trigger prefix */}
          <div className="rounded-lg border border-border/80 bg-background/60 p-3">
            <div className="mb-1.5 text-xs font-medium text-foreground">Trigger prefix</div>
            <div className="inline-flex rounded-lg border border-border bg-muted/40 p-0.5">
              {TRIGGER_PREFIX_OPTIONS.map((opt) => {
                const selected = prefix === opt;
                return (
                  <button
                    key={opt}
                    type="button"
                    disabled={savingSettings}
                    onClick={() => void applySettingPatch({ triggerPrefix: opt })}
                    style={monoFont}
                    className={[
                      "rounded-md px-2.5 py-1 text-xs font-semibold transition-colors",
                      selected
                        ? "bg-primary text-primary-foreground"
                        : "text-muted-foreground hover:text-foreground",
                    ].join(" ")}
                  >
                    {opt}
                  </button>
                );
              })}
            </div>
            <p className="mt-1.5 text-[11px] text-muted-foreground">
              Type <span style={monoFont}>{prefix}</span> in chat to open autocomplete.
            </p>
          </div>

          {/* Default click / Enter action */}
          <div className="rounded-lg border border-border/80 bg-background/60 p-3">
            <div className="mb-1.5 text-xs font-medium text-foreground">Default action</div>
            <div className="inline-flex rounded-lg border border-border bg-muted/40 p-0.5">
              {(
                [
                  { id: "insert", label: "Insert" },
                  { id: "send", label: "Instant send" },
                ] as const
              ).map((opt) => {
                const selected = defaultAction === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    disabled={savingSettings}
                    onClick={() => void applySettingPatch({ defaultAction: opt.id })}
                    className={[
                      "rounded-md px-2.5 py-1 text-xs font-medium transition-colors",
                      selected
                        ? "bg-primary text-primary-foreground"
                        : "text-muted-foreground hover:text-foreground",
                    ].join(" ")}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>
            <p className="mt-1.5 text-[11px] text-muted-foreground">
              {defaultAction === "send"
                ? "Click/Enter sends immediately; Shift+Click or Tab drafts."
                : "Click/Enter inserts into draft; Shift+Click or Ctrl+Enter sends."}
            </p>
          </div>

          {/* Insert mode */}
          <div className="rounded-lg border border-border/80 bg-background/60 p-3">
            <div className="mb-1.5 text-xs font-medium text-foreground">Insert format</div>
            <div className="inline-flex rounded-lg border border-border bg-muted/40 p-0.5">
              {(
                [
                  { id: "expand", label: "Full text" },
                  { id: "keyword", label: "Keyword" },
                ] as const
              ).map((opt) => {
                const selected = insertMode === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    disabled={savingSettings}
                    onClick={() => void applySettingPatch({ insertMode: opt.id })}
                    className={[
                      "rounded-md px-2.5 py-1 text-xs font-medium transition-colors",
                      selected
                        ? "bg-primary text-primary-foreground"
                        : "text-muted-foreground hover:text-foreground",
                    ].join(" ")}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>
            <p className="mt-1.5 text-[11px] text-muted-foreground">
              Expand prompt instructions or insert the trigger keyword.
            </p>
          </div>
        </div>

        <div className="mt-3 flex flex-wrap items-center gap-4 border-t border-border/60 pt-3">
          <label className="inline-flex cursor-pointer items-center gap-2 text-xs text-foreground select-none">
            <input
              type="checkbox"
              disabled={savingSettings}
              checked={showHoverRibbon}
              onChange={(e) => void applySettingPatch({ showHoverRibbon: e.target.checked })}
              className="h-3.5 w-3.5 rounded border-border"
            />
            <span>Show hover quick-fire ribbon</span>
          </label>
          <label className="inline-flex cursor-pointer items-center gap-2 text-xs text-foreground select-none">
            <input
              type="checkbox"
              disabled={savingSettings}
              checked={autoOpenOnTrigger}
              onChange={(e) => void applySettingPatch({ autoOpenOnTrigger: e.target.checked })}
              className="h-3.5 w-3.5 rounded border-border"
            />
            <span>Auto-open deck on trigger</span>
          </label>
          <label className="inline-flex cursor-pointer items-center gap-2 text-xs text-foreground select-none">
            <input
              type="checkbox"
              disabled={savingSettings}
              checked={showAllSnippets}
              onChange={(e) => void applySettingPatch({ showAllSnippets: e.target.checked })}
              className="h-3.5 w-3.5 rounded border-border"
            />
            <span>Include snippets without keywords</span>
          </label>
        </div>
      </div>

      {/* Macro Library Manager */}
      <div className="rounded-xl border border-border bg-card p-4 text-card-foreground">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-sm font-semibold text-foreground">Macro Library</h3>
            <p className="text-xs text-muted-foreground">
              Create, pin, edit, and add short hover descriptions for your synced Cloudroom snippets.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={installingStarter}
              onClick={() => void handleInstallStarterPack()}
              className="rounded-lg border border-border bg-background px-2.5 py-1.5 text-xs font-medium text-foreground transition-colors hover:bg-accent disabled:opacity-50"
            >
              {installingStarter ? "Loading…" : "Load Starter Pack"}
            </button>
            <button
              type="button"
              onClick={() => {
                setFormError(null);
                setNotice(null);
                setEditor({
                  id: null,
                  scope: "personal",
                  keyword: prefix,
                  name: "",
                  description: "",
                  text: "",
                  pinned: true,
                });
              }}
              className="rounded-lg bg-primary px-3 py-1.5 text-xs font-semibold text-primary-foreground transition-opacity hover:opacity-90"
            >
              + New Macro
            </button>
          </div>
        </div>

        {notice && (
          <div className="mb-3 flex items-center justify-between rounded-lg border border-border bg-muted/50 px-3 py-2 text-xs text-foreground">
            <span>{notice}</span>
            <button
              type="button"
              onClick={() => setNotice(null)}
              className="text-muted-foreground hover:text-foreground"
            >
              ✕
            </button>
          </div>
        )}

        {error && (
          <div className="mb-3 rounded-lg border border-border bg-muted/40 px-3 py-2 text-xs text-muted-foreground">
            {error}
          </div>
        )}

        {/* Inline Settings Editor */}
        {editor && (
          <div className="mb-4 rounded-xl border border-border bg-background p-3.5">
            <div className="mb-2.5 flex items-center justify-between">
              <span className="text-xs font-semibold text-foreground">
                {editor.id
                  ? editor.scope === "team"
                    ? `Edit Hover Description — ${editor.name}`
                    : `Edit Macro — ${editor.keyword || editor.name}`
                  : "Create New Macro"}
              </span>
              <button
                type="button"
                onClick={() => {
                  setEditor(null);
                  setFormError(null);
                }}
                className="text-xs text-muted-foreground hover:text-foreground"
              >
                Cancel
              </button>
            </div>

            <div className="flex flex-col gap-2.5">
              {editor.scope === "personal" && (
                <div className="grid gap-2.5 sm:grid-cols-[160px_1fr]">
                  <div>
                    <label className="mb-1 block text-[11px] font-medium text-muted-foreground">
                      Trigger keyword
                    </label>
                    <input
                      type="text"
                      value={editor.keyword}
                      onChange={(e) => setEditor({ ...editor, keyword: e.target.value })}
                      placeholder={`${prefix}review`}
                      style={monoFont}
                      className="w-full rounded-lg border border-border bg-card px-2.5 py-1.5 text-xs font-semibold text-foreground placeholder:text-muted-foreground focus:border-foreground/40 focus:outline-none"
                    />
                  </div>
                  <div>
                    <label className="mb-1 block text-[11px] font-medium text-muted-foreground">
                      Short label
                    </label>
                    <input
                      type="text"
                      value={editor.name}
                      onChange={(e) => setEditor({ ...editor, name: e.target.value })}
                      placeholder="Code Review"
                      className="w-full rounded-lg border border-border bg-card px-2.5 py-1.5 text-xs text-foreground placeholder:text-muted-foreground focus:border-foreground/40 focus:outline-none"
                    />
                  </div>
                </div>
              )}

              <div>
                <div className="mb-1 flex items-center justify-between">
                  <label className="text-[11px] font-medium text-muted-foreground">
                    Custom hover description (optional)
                  </label>
                  <span style={monoFont} className="text-[10px] text-muted-foreground">
                    {editor.description.length}/180
                  </span>
                </div>
                <input
                  type="text"
                  maxLength={180}
                  value={editor.description}
                  onChange={(e) => setEditor({ ...editor, description: e.target.value })}
                  placeholder="Short hover summary shown in the Quick-Fire Ribbon and Deck"
                  className="w-full rounded-lg border border-border bg-card px-2.5 py-1.5 text-xs text-foreground placeholder:text-muted-foreground focus:border-foreground/40 focus:outline-none"
                />
              </div>

              {editor.scope === "personal" && (
                <div>
                  <div className="mb-1 flex items-center justify-between">
                    <label className="text-[11px] font-medium text-muted-foreground">
                      Prompt instructions
                    </label>
                    <span style={monoFont} className="text-[10px] text-muted-foreground">
                      {editor.text.length} chars
                    </span>
                  </div>
                  <textarea
                    rows={4}
                    value={editor.text}
                    onChange={(e) => setEditor({ ...editor, text: e.target.value })}
                    placeholder="Write the exact instructions this macro injects into the composer..."
                    className="w-full resize-y rounded-lg border border-border bg-card px-2.5 py-2 text-xs leading-relaxed text-foreground placeholder:text-muted-foreground focus:border-foreground/40 focus:outline-none"
                  />
                </div>
              )}

              {formError && <p className="text-xs font-medium text-destructive">{formError}</p>}

              <div className="flex items-center justify-between pt-1">
                {editor.scope === "personal" ? (
                  <label className="inline-flex cursor-pointer items-center gap-2 text-xs text-muted-foreground select-none">
                    <input
                      type="checkbox"
                      checked={editor.pinned}
                      onChange={(e) => setEditor({ ...editor, pinned: e.target.checked })}
                      className="h-3.5 w-3.5 rounded border-border"
                    />
                    <span>Pin to top &amp; hover ribbon (★)</span>
                  </label>
                ) : (
                  <span className="text-[11px] text-muted-foreground">
                    Team snippet body is read-only.
                  </span>
                )}
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      setEditor(null);
                      setFormError(null);
                    }}
                    className="rounded-lg border border-border px-2.5 py-1 text-xs font-medium text-muted-foreground hover:bg-muted hover:text-foreground"
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    disabled={saving}
                    onClick={() => void handleSaveEditor()}
                    className="rounded-lg bg-foreground px-3 py-1 text-xs font-semibold text-background hover:opacity-90 disabled:opacity-50"
                  >
                    {saving ? "Saving…" : editor.id ? "Save Changes" : "Create Macro"}
                  </button>
                </div>
              </div>
            </div>
          </div>
        )}

        {/* Filter bar */}
        <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search macros by keyword, title, or description…"
            className="min-w-[220px] flex-1 rounded-lg border border-border bg-background px-2.5 py-1.5 text-xs text-foreground placeholder:text-muted-foreground focus:border-foreground/40 focus:outline-none"
          />
          <div className="flex items-center gap-2">
            <div className="inline-flex rounded-lg border border-border bg-background p-0.5 text-[11px]">
              <button
                type="button"
                onClick={() => setOnlyPinned(false)}
                className={[
                  "rounded-md px-2 py-0.5 font-medium transition-colors",
                  !onlyPinned ? "bg-accent text-foreground" : "text-muted-foreground hover:text-foreground",
                ].join(" ")}
              >
                All ({macros.length})
              </button>
              <button
                type="button"
                onClick={() => setOnlyPinned(true)}
                className={[
                  "rounded-md px-2 py-0.5 font-medium transition-colors",
                  onlyPinned ? "bg-accent text-foreground" : "text-muted-foreground hover:text-foreground",
                ].join(" ")}
              >
                ★ Pinned ({pinnedCount})
              </button>
            </div>
            <button
              type="button"
              onClick={() => void refresh(true)}
              className="rounded-lg border border-border bg-background px-2.5 py-1 text-[11px] font-medium text-muted-foreground hover:bg-accent hover:text-foreground"
            >
              Sync
            </button>
          </div>
        </div>

        {/* Macro rows */}
        {loading && macros.length === 0 ? (
          <div className="py-6 text-center text-xs text-muted-foreground">
            Loading Cloudroom snippets…
          </div>
        ) : filtered.length === 0 ? (
          <div className="flex flex-col items-center gap-2.5 rounded-lg border border-dashed border-border py-6 text-center">
            <p className="text-xs text-muted-foreground">
              {search
                ? `No macros match "${search}".`
                : "No macros yet. Load the 5-macro Starter Pack or create your first macro."}
            </p>
            {!search && (
              <button
                type="button"
                disabled={installingStarter}
                onClick={() => void handleInstallStarterPack()}
                className="rounded-lg bg-primary px-3 py-1.5 text-xs font-semibold text-primary-foreground hover:opacity-90 disabled:opacity-50"
              >
                {installingStarter ? "Loading Starter Pack…" : "Load Starter Pack"}
              </button>
            )}
          </div>
        ) : (
          <div className="flex flex-col divide-y divide-border/70 rounded-lg border border-border/80 bg-background/50">
            {filtered.map((macro) => {
              const accent = toneAccent[macro.tone];
              const confirmingDelete = confirmDeleteId === macro.id;
              return (
                <div
                  key={macro.id}
                  className="flex flex-col gap-2 px-3 py-2.5 sm:flex-row sm:items-start sm:justify-between"
                >
                  <div className="flex min-w-0 flex-1 items-start gap-2.5">
                    <div className="shrink-0 pt-0.5">
                      {macro.keyword ? (
                        <span
                          style={keycapSurfaceStyle}
                          className="inline-flex items-center gap-1.5 rounded-md border border-border bg-background px-2 py-0.5 text-[11.5px] font-semibold text-foreground"
                        >
                          <span
                            className="h-1.5 w-1.5 rounded-full"
                            style={{ backgroundColor: accent.dot }}
                          />
                          <span>{macro.keyword}</span>
                        </span>
                      ) : (
                        <span className="inline-flex items-center rounded-md border border-dashed border-border px-1.5 py-0.5 text-[10px] text-muted-foreground">
                          snippet
                        </span>
                      )}
                    </div>

                    <div className="min-w-0 flex-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="text-xs font-semibold text-foreground">{macro.name}</span>
                        {macro.pinned && (
                          <span className="text-[10px] text-muted-foreground" title="Pinned">
                            ★
                          </span>
                        )}
                        {macro.scope === "team" && (
                          <span className="rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">
                            Team
                          </span>
                        )}
                        {macro.description && (
                          <span className="rounded border border-border/70 bg-muted/40 px-1.5 py-0.5 text-[9.5px] text-muted-foreground">
                            Custom hover note
                          </span>
                        )}
                        {macro.useCount > 0 && (
                          <span
                            style={monoFont}
                            className="rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground"
                          >
                            {macro.useCount}×
                          </span>
                        )}
                      </div>
                      <p className="mt-0.5 text-xs text-foreground/85">{macro.definition}</p>
                      <p className="mt-0.5 line-clamp-1 text-[11px] text-muted-foreground">
                        {macro.text}
                      </p>
                    </div>
                  </div>

                  <div className="flex shrink-0 items-center gap-1 self-end sm:self-start">
                    {macro.scope === "personal" && (
                      <button
                        type="button"
                        onClick={() => void togglePin(macro.id, !macro.pinned)}
                        title={macro.pinned ? "Unpin" : "Pin to top"}
                        className="rounded-md border border-border/70 bg-background px-2 py-1 text-[11px] text-muted-foreground hover:bg-accent hover:text-foreground"
                      >
                        {macro.pinned ? "★ Pinned" : "☆ Pin"}
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => {
                        setFormError(null);
                        setConfirmDeleteId(null);
                        setEditor({
                          id: macro.id,
                          scope: macro.scope,
                          keyword: macro.keyword,
                          name: macro.name,
                          description: macro.description,
                          text: macro.text,
                          pinned: macro.pinned,
                        });
                      }}
                      className="rounded-md border border-border/70 bg-background px-2 py-1 text-[11px] font-medium text-foreground hover:bg-accent"
                    >
                      {macro.scope === "team" ? "Note" : "Edit"}
                    </button>
                    {macro.scope === "personal" &&
                      (confirmingDelete ? (
                        <div className="inline-flex items-center gap-1">
                          <button
                            type="button"
                            onClick={() => {
                              setConfirmDeleteId(null);
                              void deleteMacro(macro.id);
                            }}
                            className="rounded-md bg-destructive px-2 py-1 text-[11px] font-semibold text-destructive-foreground"
                          >
                            Delete?
                          </button>
                          <button
                            type="button"
                            onClick={() => setConfirmDeleteId(null)}
                            className="rounded-md border border-border px-1.5 py-1 text-[11px] text-muted-foreground hover:text-foreground"
                          >
                            No
                          </button>
                        </div>
                      ) : (
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteId(macro.id)}
                          className="rounded-md border border-border/70 bg-background px-2 py-1 text-[11px] text-muted-foreground hover:border-destructive/40 hover:text-destructive"
                        >
                          Delete
                        </button>
                      ))}
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}

export default definePluginApp((app) => {
  app.slots.experimental_appOverlay({
    id: "quick-macros-overlay",
    component: QuickMacrosOverlay,
  });

  app.slots.settingsSection({
    id: "quick-macros-manager",
    title: "Quick Macros Studio",
    description:
      "Manage your keyword macros, custom hover descriptions, Starter Pack, and composer behavior.",
    component: QuickMacrosSettingsSection,
  });

  app.composer.customize({
    id: "quick-macros",
    scopes: ["new-thread", "thread", "side-chat", "queued-message"],
    actions: [
      {
        id: "quick-macros-trigger",
        component: MacroToolbarAction,
      },
    ],
    plusMenu: [
      {
        id: "open-quick-macros",
        label: "Quick Macros",
        icon: "Command",
        description: "Browse, fire, or create keyword macros",
        run: ({ composer }) => {
          openDeckFor(composer.key, false);
        },
      },
    ],
    richText: {
      effects: [
        {
          id: "quick-macros-highlight",
          match: (text) =>
            findKeywordRanges(
              text,
              store.macros.map((m) => m.keyword),
            ),
          className: "rounded bg-accent/70 px-0.5 font-medium",
        },
      ],
    },
  });

  app.composer.experimental_registerCommand({
    id: "open-quick-macros",
    title: "Open Quick Macros",
    run: ({ composer }) => {
      openDeckFor(composer.key, false);
    },
  });
});
