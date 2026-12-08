# Dispatch

Dispatch shows attention slips in your Cloudroom window for input requests, failures, watched-thread completions, loop-thread completions, and explicit pings. Slips are stored in Cloudroom's plugin storage and can link back to their originating thread.

## Install from source

Use Cloudroom v193 or newer. From this directory, install dependencies, build the plugin, and approve its local install in Cloudroom.

```sh
npm ci
room-cli plugin build
room-cli plugin install .
```

Reload an already installed local copy after rebuilding with `room-cli plugin reload dispatch`.

## Use Dispatch

The overlay shows the highest-priority active slip. The sidebar footer shows counts and lets you watch the current thread. A watch ends after its next qualifying completion. Automatic loop alerts cover threads started by the built-in Loops plugin and Cloudroom's dedicated Cloud loop threads. Turn alerts off temporarily without interrupting explicit messages.

```sh
room-cli dispatch send --title "Review the draft" --kind input --body "Choose the release wording." --dedupe draft-review
room-cli dispatch list --all --json
room-cli dispatch watch
room-cli dispatch watch --off
room-cli dispatch clear D-001
room-cli dispatch clear --all
room-cli dispatch mute 30m
room-cli dispatch mute --off
```

The CLI uses the current thread and project by default when available. Use `dispatch_notify` from an agent to send a slip with the same defaults. Explicit pings bypass automatic mute. The CLI uses desk serials in text and JSON.

## Settings

Open Dispatch's settings in Cloudroom to choose the overlay placement and enable or disable automatic alerts for input, failures, watched completions, and loop completions. All four triggers start enabled. The placement starts at bottom right. The alert-chime setting defaults to off and can be switched to `soft` for a gentle two-note cue on new slips.

## Develop

```sh
npx tsc --noEmit
node --experimental-strip-types --test lib/*.test.ts server.test.ts
room-cli plugin build
```
