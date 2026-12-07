# Cloudroom Plugins

[![CI](https://github.com/jordnlvr/cloudroom-plugins/actions/workflows/ci.yml/badge.svg)](https://github.com/jordnlvr/cloudroom-plugins/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](./LICENSE)
[![Cloudroom](https://img.shields.io/badge/Cloudroom-Plugin%20Collection-10b981)](https://cloudroom.dev)

Three focused, zero-external-service [Cloudroom](https://cloudroom.dev) plugins built for juggling 10–15 concurrent AI coding projects without losing track of running agents, loops, or tabs.

![Cloudroom Plugins Live Demo](./assets/demo.gif)

## Included Plugins

### 1. Subagents & Loops (`thread-activity`)
Cross-workspace mission control for subagents, background loops, and optional external workers in the right sidebar.
- **This thread · Project · All projects:** Watch a single thread or switch to **All projects** to track every running thread, subagent, loop, and worker across your entire workspace with project pills and a live Fleet Strip (`Needs input · Running · Loops · Projects`).
- **Active Now vs. Recent History:** Live runs stay as full cards with 1-second ticking runtimes, vivid sky Running and amber Needs Input indicators; finished runs collapse into expandable rows (top 3 expanded by default, configurable `0–10`).
- **Interactive:** Open split, inline **Message / Steer** input on subagents, Stop, Archive / Restore, Loop Run now / Pause / Resume / Last run, and native LLM provider icons.
- **Opt-in External Workers:** Off by default (zero filesystem I/O); optionally watch a JSON status folder (such as [`agent-crew`](https://github.com/jordnlvr/agent-crew)) or preset.
- Docs: [room-plugin-thread-activity/README.md](./room-plugin-thread-activity/README.md) · [Latest Release](https://github.com/jordnlvr/cloudroom-plugins/releases/tag/thread-activity/v0.4.0)

![Subagents & Loops](./room-plugin-thread-activity/assets/screenshot-dark.png)

### 2. Project Palette (`project-palette`)
Color-code Cloudroom sidebar projects with 24 curated hues or any custom hex color, synced across devices.
- **Right-click any project → Project color:** 24 color-wheel hues + Custom Hex (`#rrggbb`) with automatic WCAG >= 4.5:1 Light/Dark contrast derivation, one-click **Pick unused color**, and an **All projects** quick manager.
- **Clean sidebar alignment:** Uncolored projects keep a neutral dot matching default project text (`currentColor`) so every project title aligns straight down the left edge across Light, Dark, and custom themes.
- **Customizable:** Toggle dot, project title tint, thread laptop/cloud icon tint, subtle project spacing/hairlines, and optional thread-header project dot.
- Docs: [room-plugin-project-palette/README.md](./room-plugin-project-palette/README.md) · [Latest Release](https://github.com/jordnlvr/cloudroom-plugins/releases/tag/project-palette/v0.3.1)

![Project Palette](./room-plugin-project-palette/assets/screenshot-dark.png)

### 3. Project Autosort (`project-autosort`)
Automatically order visible sidebar projects by live thread activity without fighting your manual drags.
- **Promote fast, demote slow:** Projects with running or needs-input threads jump to the top right away, then hold their slot through a configurable cooldown (90s default) after finishing.
- **Respects manual drags:** Detects deliberate project reorders and pauses cleanly instead of overwriting your layout.
- **In-app controls:** Right-click any project → **Pin to top (Autosort)**, plus a 1-click **Project Autosort** popover in the sidebar footer (**Sort now**, **Pause / Resume**, quick **Unpin**).
- Docs: [room-plugin-project-autosort/README.md](./room-plugin-project-autosort/README.md) · [Latest Release](https://github.com/jordnlvr/cloudroom-plugins/releases/tag/project-autosort/v0.2.1)

![Project Autosort](./room-plugin-project-autosort/assets/screenshot-dark.png)

## Install

Install any plugin directly with `room-cli`:

```sh
room-cli plugin install git:https://github.com/jordnlvr/cloudroom-plugins.git@^0.4.0 --plugin thread-activity --tag-prefix thread-activity/
room-cli plugin install git:https://github.com/jordnlvr/cloudroom-plugins.git@^0.3.1 --plugin project-palette --tag-prefix project-palette/
room-cli plugin install git:https://github.com/jordnlvr/cloudroom-plugins.git@^0.2.1 --plugin project-autosort --tag-prefix project-autosort/
```

## Contributing & Adding Plugins

See [CONTRIBUTING.md](./CONTRIBUTING.md) for the local dev/reload loop, pre-push hook setup, and checklist for adding a new plugin to this collection.

- Release history: [CHANGELOG.md](./CHANGELOG.md)
- Security & trust model: [SECURITY.md](./SECURITY.md)
- Agent guide: [AGENTS.md](./AGENTS.md)

## License

MIT — see [LICENSE](./LICENSE).
