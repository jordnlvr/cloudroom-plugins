---
name: dispatch
description: Send and manage short Cloudroom attention slips for results, failures, and decisions that need the user.
---

# Dispatch

Use `dispatch_notify` when a result, failure, or decision needs the user's attention. Pass a short `title` and optionally `body`, `kind` (`input`, `error`, `done`, or `info`), `source`, or `threadId`. The tool associates the slip with the current thread and project by default.

- `room-cli dispatch send --title "Review the staging result" --kind input --body "Choose which draft to ship."` sends a slip. Use `--dedupe KEY` to update a pending slip for the same issue. `--thread` and `--project` override the current context.
- `room-cli dispatch list --all --json` lists active slips, the snoozed count, and recent acknowledged history.
- `room-cli dispatch watch` watches the current thread for its next completion. Pass a thread ID to target another thread or use `--off` to remove the watch.
- `room-cli dispatch clear D-001` acknowledges a slip by its desk serial. `--all` clears every pending slip, including snoozed slips.
- `room-cli dispatch mute 30m` pauses automatic alerts for one minute to 24 hours. `room-cli dispatch mute --off` restores them. Explicit sends and tool pings still arrive.

Keep slips actionable and avoid secrets in titles or bodies.
