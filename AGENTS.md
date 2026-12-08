# Agent Instructions — `cloudroom-plugins`

This repository hosts Kelly Seale's Cloudroom plugins, published publicly at `https://github.com/jordnlvr/cloudroom-plugins` and indexed by Cloudroom's Plugin Store via the `cloudroom-plugin` GitHub topic and `.cloudroom/plugins.json`.

## Repository Layout

- `.cloudroom/plugins.json` — multi-plugin collection manifest (keep in sync when adding plugins).
- `room-plugin-thread-activity/` — **Subagents & Loops** (`id: thread-activity`).
- `room-plugin-project-palette/` — **Project Palette** (`id: project-palette`).
- `room-plugin-project-autosort/` — **Project Autosort** (`id: project-autosort`).
- `room-plugin-dispatch/` — **Dispatch** (`id: dispatch`).
- `room-plugin-quick-macros/` — **Quick Macros** (`id: quick-macros`).
- `HANDOFF.md` and `docs/` — local-only private notes (gitignored; never force-add or commit).

## Coding & SDK Rules

- Use `@cloudroom-dev/plugin-sdk` and `@cloudroom-dev/plugin-sdk/app` (non-deprecated hooks: `useRoomContext`, `useRoomNavigate`; manifest key `"room"`).
- Keep UI chrome strictly on Cloudroom semantic Tailwind tokens (`bg-background`, `bg-card`, `bg-muted`, `bg-accent`, `text-foreground`, `text-muted-foreground`, `text-destructive`, `border-border`). Never define custom `@theme` colors.
- Validate all RPC, CLI, and filesystem inputs strictly with Zod. Never leak raw opaque IDs (`thr_`, `auto_`, `proj_`) into end-user labels.
- Keep `PLUGIN_OVERVIEW.md` between 700–1,800 characters (`##` headings only, no `#` title, no tables, no raw HTML, no images).
- Never commit secrets, personal paths, `.bak-*` files, or private workspace notes.

## Required Verification Before Committing

Run inside each modified plugin directory:

```sh
npx tsc --noEmit
node --experimental-strip-types --test lib/*.test.ts server.test.ts   # omit server.test.ts if absent
room-cli plugin build
room-cli plugin reload <plugin-id>
room-cli plugin logs <plugin-id>
```

## Release Rules

- Each plugin uses its own semver tag prefix: `<plugin-id>/vX.Y.Z` (e.g., `thread-activity/v0.3.2`).
- **Never move or retag an existing release tag**—Cloudroom refuses moved tags. Always bump `package.json` `version` and create a new tag.
- Update `CHANGELOG.md` alongside every tagged release.
