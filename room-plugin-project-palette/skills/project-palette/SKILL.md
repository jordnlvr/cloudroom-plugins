---
name: project-palette
description: Read and change Cloudroom sidebar project colors via `room-cli project-palette`. Use when the user asks to color, recolor, auto-color, reset or list project colors, or to see the color palette.
---

# Project Palette

Each project can have one of 24 palette colors or a custom `#rrggbb` color. The color tints the project title, colors the dot left of it, tints the computer/laptop/cloud icon of every thread in that project in the left sidebar, and shows a dot in the thread header. Uncolored projects show a neutral default dot so every title lines up. Changes made via CLI or the "Project color" page (right-click a project) sync immediately.

## Commands

- `room-cli project-palette list [--json]` — current assignments (`projectId  colorId (Name)`; custom colors show `(custom)`)
- `room-cli project-palette palette [--json]` — the 24 color ids, around the color wheel: crimson, rose, coral, orange, tangerine, amber, gold, olive, lime, green, emerald, mint, teal, cyan, cerulean, sky, blue, indigo, violet, purple, orchid, magenta, pink, slate
- `room-cli project-palette set <projectId> <colorId|#rrggbb> [--json]` — set a project's color; quote hex (`'#3b82f6'`) so the shell does not treat `#` as a comment
- `room-cli project-palette auto <projectId> [--json]` — give a project the first palette color no other project uses (least-used once all 24 are taken; custom colors never count)
- `room-cli project-palette clear <projectId> [--json]` — reset a project to the default (neutral dot)

## Rules

- Get real project ids from `room-cli project list`; never guess an id. Ids may contain only letters, digits, `-` and `_`.
- Prefer `auto` when the user wants "a distinct color" without naming one. Use a custom hex only when the user names an exact color; it is stored lowercase and readable text/dot variants are derived automatically.
- Uncolored projects follow the `defaultMode` setting: `neutral` (neutral dot, no tint) or `auto-unused` (shown with an unused color without storing it). Change it with `room-cli plugin config project-palette set defaultMode auto-unused`.
- Other settings: `projectSeparator` (`spacing` default, `hairline`, `none`) and `showThreadHeaderDot` (default `true`), via `room-cli plugin config project-palette set <key> <value>`.
- Change colors only through `room-cli project-palette`, never by editing plugin storage or `cloudroom.db`.
