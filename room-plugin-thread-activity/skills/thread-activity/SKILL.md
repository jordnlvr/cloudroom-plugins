---
name: thread-activity
description: Inspect Cloudroom subagents, background loops, and optional external workers in the right sidebar or with the read-only room-cli thread-activity show command.
---

# Subagents & Loops

Open **Subagents & Loops** from a thread header or the right sidebar. **Active Now** puts subagents waiting for input first and shows live workers and current loops. **Recent History** opens the three newest finished items by default. Set `expandedHistoryCount` (0–10) to change how many start open. Choose **Show more** to see older entries.

Use **Subagents** to open, message, or stop a child thread. Use **Archived** to include archived children and restore them. For loops, inspect the schedule or next run, run on demand, pause or resume, or open the last run. Completed one-shot wakes are in history.

Use **This thread** or **Project** to scope loops and external workers together. The external feed starts off. Set `externalMode` to `json-folder` for generic JSON statuses or `evo-crew` for the Evo Crew preset. Configure `externalRunsDir` and optionally `externalLabel` in plugin settings. Open **Report** or **Diff** on a worker when the corresponding file is available.

```sh
room-cli thread-activity show [threadId] [--include-archived] [--json]
```

Omit `threadId` inside Cloudroom to inspect the invoking thread. Use `--include-archived` to include archived children. JSON includes subagents, loops, optional external workers in `crewRuns`, `externalConfig`, `crewCoverage`, per-source warnings, and the fetch time. Treat `partial` coverage as an incomplete worker list. The CLI is read-only.

For maintenance, `activity_get` serves the panel and header. Use the documented subagent and loop actions in the interactive panel. See the plugin README for the worker schema and local build instructions.
