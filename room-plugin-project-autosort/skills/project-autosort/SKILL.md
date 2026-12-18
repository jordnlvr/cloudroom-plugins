---
name: project-autosort
description: Check, run, pause, resume, pin or unpin Project Autosort, which orders Cloudroom's sidebar projects by live thread activity, via `room-cli project-autosort`. Use when the user asks why projects moved or stopped moving, wants the sidebar sorted now, wants auto-sorting paused or resumed, or wants a project pinned to the top.
---

# Project Autosort

Project Autosort keeps visible sidebar projects ordered by thread activity (running projects first by default). It writes the `sidebar.sectionOrder` UI preference only when the order changes. A project that finishes keeps its top slot for `demoteCooldownSec` (default 90 s) before it sinks. If the user drags projects into their own order, automatic sorting pauses with reason `manual-reorder` instead of undoing the drag.

## Commands

- `room-cli project-autosort status [--json]`: active, enabled or paused, the pause reason (`user` or `manual-reorder`), mode, pinned projects (`pinnedProjectIds`) and setting-locked projects (`lockedTop`), demote cooldown, how many projects are cooling down (`heldCount`), whether Cloudroom's built-in `sidebar.autoLiftActiveProjects` conflicts (`autoLiftConflict`), and the last sort time and order.
- `room-cli project-autosort now [--json]`: sort immediately and print the ranked projects with running-thread counts. Works while paused and does not resume.
- `room-cli project-autosort pause [--json]`: stop automatic sorting; settings are kept.
- `room-cli project-autosort resume [--json]`: clear the pause (including a manual-drag pause) and sort once.
- `room-cli project-autosort pin <projectId> [--json]` / `unpin <projectId> [--json]`: pin a project to the top by id (the `project:<id>` entries in `status --json` `lastOrder`) or remove the pin.

In the app: the **Project Autosort** popover in the sidebar footer, and **Pin to top (Autosort)** in any project's right-click menu.

## Settings

Change with `room-cli plugin config project-autosort set <key> <value>`:
- `enabled` (true/false), `mode` (`running-first`, `last-active`, `last-created`),
- `lockedTopProjects` (comma-separated project names or ids, kept at the top after pinned ids),
- `debounceMs` (wait after thread activity before reordering; default 1500),
- `demoteCooldownSec` (0 to 600; default 90; 0 demotes at once),
- `yieldOnManualDrag` (true/false; default true).

## Rules

- Run `status` first when the user asks why the sidebar moved or stopped moving; report mode, pins, pause reason and cooldown.
- `pausedReason: manual-reorder` means the user dragged projects. Tell them, and only `resume` if they want auto-sorting back: resume replaces their order.
- If `autoLiftConflict` is true, Cloudroom's built-in **Settings → Appearance → Auto-lift active projects** (`sidebar.autoLiftActiveProjects`) is also enabled and competing for `sidebar.sectionOrder`. Recommend disabling it (`room-cli settings ui set sidebar.autoLiftActiveProjects false`).
- Use `pause` (not `enabled=false`) for a temporary stop, so the user's setting is kept.
- Use `pin`/`unpin` for one project; use `lockedTopProjects` only when the user wants names in settings.
- Use `--json` when you need to parse the output.
- Do not write `sidebar.sectionOrder` yourself while auto-sort is active; with `yieldOnManualDrag` on it would pause sorting, and with it off it would be re-sorted on the next thread change. Pause first, or pin the project.
