# room-plugin-project-autosort

Cloudroom plugin (**Project Autosort**, v0.2.2). It keeps the left sidebar's visible projects ordered by live thread activity: projects with running threads rise to the top and idle projects sink. It writes the `sidebar.sectionOrder` UI preference, and adds two small in-app controls: a sidebar-footer popover and a right-click **Pin to top (Autosort)** project page.

## Files

- `server.ts`: settings, `thread:changed` subscription, debounced and serialized sync, demote-cooldown timer, manual-drag yield, RPC contract, realtime topic and `room-cli project-autosort` command.
- `lib/sort.ts`: pure sorting engine (no imports): `computeProjectOrder`, `updateActiveHoldMap`, `detectManualReorder`, `singleLiftToTopId`, `isAutoLiftCandidate`, `mergePinnedList`, `parseLockedList`, `isActiveStatus`, `ordersEqual`.
- `app.tsx`: frontend (SDK + React only, host semantic Tailwind classes): sidebar-footer disclosure and the project-action pin page.
- `lib/sort.test.ts`, `server.test.ts`: unit tests (pure engine and fake plugin host).
- `skills/project-autosort/SKILL.md`: agent skill for the CLI.
- `PLUGIN_OVERVIEW.md`: store listing text.

## How it works

1. Reads `room.sdk.projects.list()` (visible standard projects), `room.sdk.threads.list({ archived: false, includeHidden: false, limit: 500 })` and `room.sdk.system.uiPreferences.list()`.
2. Ignores archived and hidden threads. A thread counts as running when its status is `active`, `starting` or `stopping`, or it has a pending interaction (needs input).
3. Orders projects: pinned projects first (right-click/CLI pins in pin order, then `lockedTopProjects`), then by the selected mode, then by the existing sidebar position, then by name.
4. **Promote fast, demote slow** (`running-first` mode): a project joins the running tier on the next debounced sync after a thread starts. When its last thread finishes, it keeps that slot for `demoteCooldownSec` (default 90 s), counted from the sync that saw it finish. One timer re-sorts when the earliest hold expires. Holds live in memory only.
5. Rebuilds `sidebar.sectionOrder`: every non-project section (`pinned`, `threads`, custom) keeps its place; the existing `project:*` slots are refilled in the new order; stale `project:*` ids (hidden or deleted) are dropped; visible projects without a slot are added after the last project slot (or after `pinned`).
6. Writes only when the order changed, with `expectedRevision`. On a revision conflict (409 / stale revision) it re-reads and retries once.
7. **Yield on manual drag (and Auto-lift compatibility):** after each sort the project order is saved as `lastWrittenProjectIds`. Before an automatic sort, if `yieldOnManualDrag` is on and at least two projects from that list are still in the sidebar in a different relative order, the plugin does not write. It pauses with `pausedReason: "manual-reorder"`, logs `paused: manual project drag detected` and publishes `autosort-changed`. The check runs again after a 409, so a drag that lands mid-write is also kept. Adding, hiding or deleting a project, or moving non-project sections, is not a drag. If Cloudroom's built-in **Auto-lift active projects** (`sidebar.autoLiftActiveProjects`) is enabled, single-project lifts to slot 0 for a currently active or newly updated project are ignored instead of falsely pausing sorting (dragging an idle project to the top still pauses), and `autoLiftConflict` is surfaced in status and the footer popover.

Triggers: one sync 500 ms after load, every `thread:changed` event (debounced by `debounceMs`, coalesced, one run at a time), every settings change, every pin change (when active) and the cooldown-expiry timer. Timers and the subscription are cleaned up on dispose.

Realtime: `room.realtime.publish("autosort-changed", { ts })` after each sort, pause, resume, pin, unpin and manual-drag yield; the UI refreshes on it and after a reconnect.

## Settings

| Key | Type | Default | Meaning |
| --- | --- | --- | --- |
| `enabled` | boolean | `true` | Auto-sort on thread activity. |
| `mode` | select | `running-first` | `running-first` (running, then last active), `last-active` (most recent thread activity), `last-created` (most recently started thread). |
| `lockedTopProjects` | string | `""` | Comma- or newline-separated project names or ids kept at the top, in order (case-insensitive). Merged after right-click/CLI pins. |
| `debounceMs` | number | `1500` | Wait after thread activity before reordering (clamped 0 to 60000). |
| `demoteCooldownSec` | number | `90` | Seconds a finished project keeps its running-tier slot (clamped 0 to 600; 0 demotes at once). |
| `yieldOnManualDrag` | boolean | `true` | Pause automatic sorting when you drag projects into your own order. |

`room-cli plugin config project-autosort set mode last-active`

Auto-sort is active when `enabled` is true and the plugin is not paused. Plugin KV holds `paused`, `pausedReason` (`user` or `manual-reorder`), `pinnedProjectIds` and `lastWrittenProjectIds`, so `pause`/`resume` never change your `enabled` setting. Turning `enabled` back on starts a fresh drag baseline.

## In-app controls

- **Sidebar footer → Project Autosort** (disclosure): status badge (`Active`, `Paused`, `Paused · manual drag`, `Off in settings`), mode, `N cooling down`, **Sort now**, **Pause / Resume**, and pinned projects with one-click unpin.
- **Right-click a project → Pin to top (Autosort)**: the project's pin state with **Pin to top / Unpin from top**, **Sort sidebar now**, **Back to project**, and a list of all projects with Pin / Unpin toggles. Pins made while paused apply on the next sort.

## CLI

```
room-cli project-autosort status [--json]           # active/paused (and why), mode, pins, cooldown, last sort
room-cli project-autosort now [--json]              # sort now (even when paused; does not resume) and print the ranking
room-cli project-autosort pause [--json]            # stop automatic sorting
room-cli project-autosort resume [--json]           # resume, clear the pause reason and sort once
room-cli project-autosort pin <projectId> [--json]  # pin a project to the top
room-cli project-autosort unpin <projectId> [--json]
```

RPC methods: `autosort_status`, `autosort_run`, `autosort_pause`, `autosort_resume` take `null`; `autosort_pin` and `autosort_unpin` take `{ projectId }` (strict object; id is 1 to 128 of `A-Z a-z 0-9 _ -`; pin also checks the project exists, at most 100 pins). `autosort_status` returns `{ active, enabled, paused, pausedReason, mode, lockedTop, pinnedProjectIds, demoteCooldownSec, yieldOnManualDrag, autoLiftConflict, lastSortedAt, lastOrder, heldCount }`.

`now` and `resume` never yield to a drag: their result becomes the new baseline. If the plugin was paused for a manual drag, `now` sorts once and leaves it paused with reason `user`.

## Develop

```
npm install
npx tsc --noEmit
node --experimental-strip-types --test lib/sort.test.ts server.test.ts
room-cli plugin install .
room-cli plugin reload project-autosort
```

Notes:
- The sidebar only shows `sidebar.sectionOrder` in project organization mode; the plugin writes it regardless.
- `threads.list` is capped at 500 open threads; projects whose only threads are older than that rank as idle.
- The host's revision-conflict error shape is not typed in SDK 0.6.58; `isRevisionConflict` accepts `status`/`statusCode` 409 or a conflict/revision message.
- Running state is observed at sync time (thread events and the expiry timer), so a cooldown starts at the first sync after a project's threads stop.
