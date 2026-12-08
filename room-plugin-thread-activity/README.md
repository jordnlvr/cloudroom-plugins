# Subagents & Loops

Open **Subagents & Loops** from a Cloudroom thread header or the right sidebar. The header counts active subagents, external workers, and enabled or running loops linked to the thread. An amber pulse signals a subagent waiting for input. A blue pulse signals live work.

- **Active Now** shows subagents, workers, and current loops. Open a child in a split pane, message it, or stop it. Run, pause, or resume a loop and open its last run from the same panel.
- **Recent History** opens the three newest finished items by default. **Expanded recent history items** (`expandedHistoryCount`, 0–10) controls how many start open. The list shows at least eight items when available, with **Show more** for older entries. Use **Archived** to include and restore archived threads.
- **This thread** shows child threads and linked loops and workers. **Project** includes the same child threads plus project loops and workers. **All projects** brings in visible threads, background loops, and optional workers across the workspace, with project names on cards when available. The scope control stays available on every activity tab.
- **Auto-open side panel** (`autoOpenPanel`) is `off` by default. `always` opens the panel once per new thread on desktop; `active` opens it once when that thread has active work. Opening the panel manually or automatically records the thread in a 500-entry local storage history so closing the panel isn't overridden on recent threads.
- The **Fleet Summary** shows items needing input, running work, and enabled or running loops in the selected scope. **All projects** adds the number of projects with activity. Running threads and workers show elapsed time that updates every second. An inactive thread can offer a shortcut to live work in other projects.

All projects lists up to 60 threads from the 120 most recent visible open threads, excluding the thread whose panel is open. Requests for input appear first, then live work, then recent threads. Previews load for up to ten open threads. The panel queries loops across up to 20 visible standard projects at four projects per batch.

## External worker settings

| Setting | Values |
| --- | --- |
| External worker feed | `externalMode` defaults to `off`. Choose `json-folder` for generic workers or `evo-crew` for Evo Crew status files. |
| External runs folder | `externalRunsDir` is the folder on the Cloudroom server host. Use an absolute path. The Evo Crew preset uses `C:\Workspace\01_Evo\data\crew\runs` when this is blank. |
| External section label | `externalLabel` overrides the default label **External Workers** or **Evo Crew**. |

Off mode does zero filesystem reads and starts no watcher. Settings changes apply without a reload. Upgrading an existing Evo Crew installation requires choosing the Evo Crew preset.

Use one `<id>.status.json` file per generic worker. The file's `id` must match its name and may contain letters, digits, hyphens, underscores, and periods.

```json
{
  "schemaVersion": 1,
  "id": "reindex-notes",
  "title": "Reindex notes",
  "state": "running",
  "updatedAt": "2026-12-07T17:55:00Z",
  "threadId": "thr_example",
  "name": "Avery",
  "summary": "Refreshing the local search index."
}
```

States are `queued`, `running`, `succeeded`, `failed`, and `cancelled`. The timestamp accepts an ISO date with timezone or Unix milliseconds. Optional fields are `projectId`, `threadId`, `cwd`, `role`, `name`, `provider`, `model`, `summary`, and `durationMs`.

The reader matches the thread first, then the explicit project ID or an absolute working directory inside a project source. Evo Crew uses its launch-session ID and working directory. **All projects** includes recent workers from the configured feed, including runs whose project is unknown. Each refresh reads up to 400 status files by modification time and returns up to 60 matches, with live work first. Oversized status files above 256 KiB and symlinked files are skipped. Reports and diffs open from regular sibling files named `<id>.md` and `<id>.diff`.

## CLI

```sh
room-cli thread-activity show [threadId] [--all] [--include-archived] [--json]
```

The command reads the invoking thread by default. Supply an ID in an unscoped terminal. Use `--all` for workspace scope and `--include-archived` to include archived results in that scope. JSON includes `thread`, `subagents` (workspace threads with `--all`), `loops`, `crewRuns`, `fleet`, `externalConfig`, `crewCoverage` (`complete`, `partial`, or `unavailable`), source warnings, and `fetchedAt`.

## Build and verify

```sh
npm install
npx tsc --noEmit
node --experimental-strip-types --test lib/format.test.ts lib/crew.test.ts
room-cli plugin build
```

The build generates `dist/server.js`, `dist/app.js`, `dist/app.css`, and the server and app metadata. Run `room-cli plugin install .` and approve the local install in Cloudroom. Use `room-cli plugin reload thread-activity` after building an installed local copy.

## Plugin internals

- `server.ts` combines the Threads and Projects SDKs, the external worker adapter, and the built-in Automations plugin. `activity_get` loads previews for up to ten open subagents in groups of four. Subagent and loop actions use the native APIs.
- `lib/crew.ts` validates status files, matches scopes, and discovers artifact paths. `lib/format.ts` formats task and activity labels.
- `app.tsx` registers the `activity` panel and `activity-pill` header action. Thread events and enabled feed changes publish `activity-changed`. Live work and imminent loops enable fallback polling.
