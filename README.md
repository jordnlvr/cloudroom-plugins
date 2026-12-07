# Cloudroom Plugins

Three lightweight, focused [Cloudroom](https://cloudroom.dev) plugins for busy multi-project workflows.

## Included Plugins

### 1. Subagents & Loops (`thread-activity`)
Monitor and steer a thread's subagents, background loops, and optional external workers from the right sidebar.
- **Active Now vs. Recent History:** Live runs stay as full cards on top with vivid sky Running and amber Needs Input indicators; finished runs collapse into expandable rows (top 3 expanded by default, configurable `0–10`).
- **Interactive:** Open split, inline **Message / Steer** input on subagents, Stop, Archive / Restore, Loop Run now / Pause / Resume / Last run, and native LLM provider icons.
- **Opt-in External Workers:** Off by default (zero filesystem I/O); optionally watch a JSON status folder or preset.
- Docs: [room-plugin-thread-activity/README.md](./room-plugin-thread-activity/README.md)

### 2. Project Palette (`project-palette`)
Color-code Cloudroom sidebar projects with 24 curated hues or any custom hex color, synced across devices.
- **Right-click any project → Project color:** 24 color-wheel hues + Custom Hex (`#rrggbb`) with automatic WCAG >= 4.5:1 Light/Dark contrast derivation, one-click **Pick unused color**, and an **All projects** quick manager.
- **Clean sidebar alignment:** Uncolored projects keep a neutral dot matching default project text (`currentColor`) so every project title aligns straight down the left edge.
- **Customizable:** Toggle dot, project title tint, thread laptop/cloud icon tint, subtle project spacing/hairlines, and optional thread-header project dot.
- Docs: [room-plugin-project-palette/README.md](./room-plugin-project-palette/README.md)

### 3. Project Autosort (`project-autosort`)
Automatically order visible sidebar projects by live thread activity without fighting your manual drags.
- **Promote fast, demote slow:** Projects with running or needs-input threads jump to the top right away, then hold their slot through a configurable cooldown (90s default) after finishing.
- **Respects manual drags:** Detects deliberate project reorders and pauses cleanly instead of overwriting your layout.
- **In-app controls:** Right-click any project → **Pin to top (Autosort)**, plus a 1-click **Project Autosort** popover in the sidebar footer (**Sort now**, **Pause / Resume**, quick **Unpin**).
- Docs: [room-plugin-project-autosort/README.md](./room-plugin-project-autosort/README.md)

## Install

Install any plugin directly with `room-cli`:

```sh
room-cli plugin install git:https://github.com/jordnlvr/cloudroom-plugins.git@^0.3.1 --plugin thread-activity --tag-prefix thread-activity/
room-cli plugin install git:https://github.com/jordnlvr/cloudroom-plugins.git@^0.3.0 --plugin project-palette --tag-prefix project-palette/
room-cli plugin install git:https://github.com/jordnlvr/cloudroom-plugins.git@^0.2.0 --plugin project-autosort --tag-prefix project-autosort/
```

## Development

Each plugin is self-contained under its own directory:

```sh
cd room-plugin-thread-activity   # or room-plugin-project-palette / room-plugin-project-autosort
npm ci
npx tsc --noEmit
node --experimental-strip-types --test lib/*.test.ts
room-cli plugin build
```

## License

MIT — see [LICENSE](./LICENSE).
