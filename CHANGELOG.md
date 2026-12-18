# Changelog

Each plugin in this repository is versioned independently with `<plugin-id>/vX.Y.Z` tags.

## `project-autosort/v0.2.2` — 2026-12-18
- **Cloudroom Auto-lift compatibility:** Stopped Cloudroom's built-in **Auto-lift active projects** (`sidebar.autoLiftActiveProjects`) from falsely triggering a `manual-reorder` pause when it lifts an active or newly updated project to the top of `sidebar.sectionOrder`. Genuine manual drags (including dragging an idle project to the top) still pause auto-sorting.
- **Conflict detection & warning:** Added `autoLiftConflict` to `autosort_status`, `room-cli project-autosort status`, and the sidebar footer popover so users see a clear prompt to turn off **Settings → Appearance → Auto-lift active projects** instead of letting both rewrite sidebar order.

## `quick-macros/v0.1.0` — 2026-12-08
- **Quick Macros (`room-plugin-quick-macros`):** Initial public release of the zero-shift `!` command deck, hover quick-fire ribbon, live trigger autocomplete, custom hover descriptions, and 1-click send synced with Cloudroom Snippets.
- **Zero-shift floating overlay:** Anchors both the Hover Quick-Fire Ribbon and Full Command Deck in `experimental_appOverlay` directly above the `! Macros` composer button with a 10px transparent hover bridge, live fuzzy filtering, usage ranking, and inline Create / Edit sheets.
- **Custom descriptions & Starter Pack:** Stores per-macro short hover notes in plugin KV with clean auto-summary fallback, plus an optional 1-click 5-macro Starter Pack (`!review`, `!ship`, `!plain`, `!plan`, `!fix`) that never overwrites existing user snippets.
- **Settings Studio, CLI & Bundled Skill:** First-class `settingsSection` manager for macros and preferences (`!` / `;` / `::` trigger prefix, hover ribbon toggle, auto-open toggle, insert-vs-instant-send default), `room-cli quick-macros` (`status`, `describe`, `starter-pack`), and bundled `skills/quick-macros/SKILL.md`.

## `dispatch/v0.1.1` — 2026-12-08
- **Sidebar footer icon fix:** Switched the sidebar footer registration icon from `"Bell"` (which fell back to Cloudroom's default lightning-bolt glyph) to the registered `"BellDot"` host icon.

## `dispatch/v0.1.0` — 2026-12-08
- **Dispatch (`room-plugin-dispatch`):** Initial public release of in-window Control-Room Tally attention slips for Cloudroom.
- **Theme-adaptive UI:** Brushed anodized chassis, glass severity lamp (`Needs input`, `Done`, `Failed`, `Info`), mechanical counter steppers, recessed switches (`Open thread ↵`, `Snooze S`, `Clear Space`), Esc-to-pill collapse, sidebar footer drawer, optional soft 2-note chime, and non-overlapping overlay positioning derived from live Cloudroom semantic CSS variables.
- **Automation & Agent Native:** Persistent KV slip desk, automatic lifecycle triggers (`interaction.pending`, `thread.failed`, watched and loop `thread.idle`, archive/delete cleanup), `room-cli dispatch` (`send`, `list`, `clear`, `watch`, `mute`), `dispatch_notify` agent tool, and bundled agent skill.

## `thread-activity/v0.4.4` — 2026-12-07
- **Spacing polish:** Added bottom padding (`pb-3.5`) under the top notice/cross-project banner when `Active now` is empty and balanced top padding (`pt-3.5`) on `Recent history` so the `View All projects` card never sits flush against the history divider.

## `thread-activity/v0.4.3` — 2026-12-07
- **Visible scope selector:** `This thread` / `Project` / `All projects` are now flush underline tabs with a lime bar on the header divider, under the lime filter pills. A thin dark edge keeps the lime marks visible in Light mode without any `dark:` variant. **Archived** becomes an ink chip with a check when on.
- **No ID jargon:** Run IDs, thread, loop and project IDs, UUIDs and long numeric IDs are removed from titles, summaries and labels instead of showing `[reference]`. Crew run titles and summaries now pass through the same redaction.
- **Optional auto-open:** New **Auto-open side panel** setting (`autoOpenPanel`, default `off`). `always` opens the panel once per new desktop thread; `active` opens it once when activity starts. A closed panel never reopens for that thread.
- **Clearer states and touch:** Failed pills use a neutral fill with a red border and dot, history titles wrap to two lines, and buttons grow to touch size on coarse pointers.

## `thread-activity/v0.4.2` — 2026-12-07
- **First-class Cloudroom theme integration:** Replaced muddy translucent primary washes and multi-color icon boxes with Cloudroom’s exact solid `bg-primary` / `text-primary-foreground` accent on active filter pills, the `Active now` badge, and live pulsing dots—matching the active Cloudroom theme cleanly across Dark, Light, and custom palettes.
- **Neutral rounded LLM icon tiles:** History rows and active cards use crisp monochrome rounded squares around real LLM provider icons (`border-border bg-background`) while keeping amber/destructive reserved strictly for waiting (`Needs input`, `Pending`, `Partial`) and error states.

## `thread-activity/v0.4.1` — 2026-12-07
- **Colour-coded category lanes:** Filter pills carry their own colour (All primary, Subagents/Threads sky, external workers violet, Loops emerald) with a dot and plain count, and active cards lead with a matching category tile.
- **Recent history band:** History sits in a full-bleed muted band with two-line rows (title and time, then status, project and byline) and the real LLM provider icon in each row’s tile.
- **Framed utility bar:** `This thread` / `Project` / `All projects`, `Archived` and Refresh share one framed bar that fits a 360 px panel.
- **Status and coverage:** `Pending` and `Queued` now read amber (waiting) instead of running blue, and coverage warnings move to a quiet footnote at the bottom.
- **RPC JSON serialization fix:** Normalized `projectName` and `projectId` to `null` (never `undefined`) in `activity_get` results so Cloudroom's strict JSON-value RPC validator never fails on thread or project scopes.

## `thread-activity/v0.4.0` — 2026-12-07
- **Cross-Workspace `All projects` Mission Control:** Switch cleanly between `This thread`, `Project`, and `All projects` to track live threads, subagents, loops, and external workers across all visible projects with project name pills and a 1-click shortcut when the current thread is idle.
- **Live Fleet Summary Strip & 1-Second Timers:** Compact top summary strip (`Needs input`, `Running`, `Loops`, `Projects`) and live 1-second ticking elapsed timers on active cards.
- **CLI `--all` Flag:** `room-cli thread-activity show --all [--json]` inspects activity across the entire workspace.

## `thread-activity/v0.3.2` — 2026-12-07
- Storefront polish: custom monochrome SVG icon (`./assets/icon.svg`), Dark & Light Store screenshots (`bbMarketplace.screenshots`), search `keywords`, and full package metadata (`author`, `homepage`, `bugs`, `repository`).

## `project-palette/v0.3.1` — 2026-12-07
- Storefront polish: custom monochrome SVG icon (`./assets/icon.svg`), Dark & Light Store screenshots (`bbMarketplace.screenshots`), search `keywords`, and full package metadata (`author`, `homepage`, `bugs`, `repository`).

## `project-autosort/v0.2.1` — 2026-12-07
- Storefront polish: custom monochrome SVG icon (`./assets/icon.svg`), Dark & Light Store screenshots (`bbMarketplace.screenshots`), search `keywords`, and full package metadata (`author`, `homepage`, `bugs`, `repository`).

## `thread-activity/v0.3.1` — 2026-12-07
- **Subagents & Loops:** Right-sidebar activity dock and thread header live indicator.
- **Active Now vs. Recent History:** Full interactive cards for live/waiting work, expandable rows for history (top 3 expanded by default, configurable `0–10` via `expandedHistoryCount`).
- Vivid amber Needs Input and sky Running indicators, solid stop button icon, inline subagent message/steer box, native LLM provider icons, and opt-in External Workers feed (`off` by default, generic JSON status folder, or preset).

## `project-palette/v0.3.0` — 2026-12-07
- **Project Palette:** Right-click project color coding synced via server KV across desktop and remote clients.
- 24 color-wheel hues plus Custom Hex (`#rrggbb`) with automatic WCAG >= 4.5:1 Light/Dark text contrast derivation.
- Default `currentColor` neutral dot keeps every project title aligned cleanly across all themes.
- Configurable dot, title tint, thread laptop/cloud icon tint, subtle project spacing/hairlines, and thread-header project dot.

## `project-autosort/v0.2.0` — 2026-12-07
- **Project Autosort:** Automatic `sidebar.sectionOrder` sorting by live thread activity.
- Promote-fast / demote-slow 90s cooldown hysteresis seeded when a running project finishes.
- Automatic yield/pause (`manual-reorder`) when deliberate manual drags are detected, including mid-write 409 conflicts.
- Right-click **Pin to top (Autosort)** action and 1-click sidebar footer control popover (`Sort now`, `Pause / Resume`, `Unpin`).
