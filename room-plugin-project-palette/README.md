# room-plugin-project-palette

Per-project colors for Cloudroom's left sidebar. Right-click a project (or open its `...` menu) → **Project color** to pick one of 24 palette colors or any custom `#rrggbb`. The color adds a dot left of the project title, tints the title, tints the computer/laptop/cloud/server icon on every thread of that project (project list, Pinned and custom sections), and shows a small dot in the thread header.

When dots are on, every project title gets a 7 px dot with the same 13 px gutter: colored projects show their color, uncolored projects show a calm neutral default dot (`#71717a` in light mode, `#d4d4d8` in dark mode), so all titles share one straight left edge. Custom hex colors get derived light/dark text colors with at least 4.5:1 contrast on the light (`#f4f4f4`) and dark (`#101010`) sidebars, and dots with at least 3:1.

## Files

- `server.ts` — settings, KV storage (`project-palette` key), typed RPC (`colors_list`, `colors_set`, `colors_assign_unused`, `colors_clear`, `colors_clear_all`), `room-cli project-palette` command, and the `colors-changed` realtime event.
- `app.tsx` — three slots, no sidebar nav item:
  - `experimental_appOverlay` `sidebar-palette-applier`: renders nothing; writes the generated CSS into `<style id="room-plugin-project-palette-style">` and removes it on unmount.
  - `experimental_projectAction` `project-palette` (title **Project color**): the picker page (live preview with the same neutral dot for uncolored projects, quick actions, 24-swatch grid with "In use" pills, custom color row with light/dark contrast preview, all-projects overview).
  - `experimental_threadHeaderAction` `project-color-indicator`: an 8 px dot in the thread header (tooltip `Project · Color`); renders nothing when the setting is off or the thread's project is uncolored.
- `lib/palette.ts` — the 24 swatches (light/dark text and dot colors) and pure helpers `getSwatch`, `normalizeColorValue`, `resolveSwatch` (palette id or derived custom-hex swatch), `pickUnusedColorId`, `resolveEffectiveColors`, `buildSidebarColorCss`.
- `lib/palette.test.ts`, `server.test.ts` — unit tests (palette, contrast, custom-hex derivation, neutral default dot, separators, CSS sanitizing, RPC, CLI, concurrent writes).
- `skills/project-palette/SKILL.md` — agent skill for `room-cli project-palette`.
- `PLUGIN_OVERVIEW.md` — store listing overview shown below `room.description`.

Licensed MIT (see `LICENSE`). Marketplace category: `themes-and-appearance`.

## Settings

| Key | Type | Default | Effect |
| --- | --- | --- | --- |
| `showColorDot` | boolean | `true` | Dot left of the project title |
| `colorProjectTitle` | boolean | `true` | Tint the project title |
| `colorThreadIcons` | boolean | `true` | Tint thread computer icons |
| `defaultMode` | select | `neutral` | `neutral` keeps uncolored projects untinted with a neutral dot; `auto-unused` shows each uncolored visible project with an unused color (not stored) |
| `projectSeparator` | select | `spacing` | `spacing` adds 8 px between project blocks; `hairline` adds spacing plus a faint divider; `none` keeps Cloudroom's default |
| `showThreadHeaderDot` | boolean | `true` | Project color dot in the thread header |

## CLI

```
room-cli project-palette list [--json]
room-cli project-palette set <projectId> <colorId|#rrggbb> [--json]
room-cli project-palette auto <projectId> [--json]
room-cli project-palette clear <projectId> [--json]
room-cli project-palette palette [--json]
```

Project ids must match `^[a-zA-Z0-9_-]+$` (max 128); only such ids reach generated CSS selectors. Colors are a palette id or exactly `#rrggbb` (stored lowercase); quote hex in shells where `#` starts a comment (`'#3b82f6'`).

## Sidebar contract

The CSS targets Cloudroom's sidebar markup: `[data-sidebar-sticky-project-item][data-sidebar-project-id]` → `span.truncate[title]` for the title and dot (the neutral default dot applies to every such item; per-project dot colors use the same theme prefix and come later, so they win), `[data-sidebar-sticky-project-item] + [data-sidebar-sticky-project-item]` for project separation, and `[data-sidebar-thread-id][data-sidebar-project-id] ~ *` → `[data-icon="Laptop"|"Cloud"|"Server"]`, `[data-sidebar-thread-computer-use-icon]` for thread icons. Light vs dark is `html:not(.dark)` vs `html.dark`. If a Cloudroom update renames these attributes, colors silently stop applying; update `buildSidebarColorCss` in `lib/palette.ts`.

## Test

```
npx tsc --noEmit
node --experimental-strip-types --test lib/palette.test.ts server.test.ts
```

## Install & develop

```
npm install
room-cli plugin install .
room-cli plugin reload project-palette
room-cli plugin config project-palette
room-cli plugin config project-palette set defaultMode auto-unused
```

Run `room-cli plugin dev` to rebuild and reload automatically on save.

## UI components

Components in `components/ui/` are vendored source you own — edit them freely. Add more from Cloudroom's component registry (configured in `components.json`):

```
npx shadcn add @cloudroom/select @cloudroom/table
```

Run `npm install` before `room-cli plugin build`. React and host-shimmed packages (Radix portal primitives, `sonner`, `@cloudroom-dev/plugin-sdk`) are provided by Cloudroom at runtime so plugins share one host instance. Keep shimmed packages in `devDependencies` for typechecking (never in `dependencies`, or you will bundle duplicates); `room-cli plugin types` keeps them pinned to your host version. Ship `dist/` in your npm tarball or Git repo so users never need npm at install time.

## Manifest

`package.json` defines how Cloudroom loads and builds the plugin:

- `room.server` — backend entry (required).
- `room.app` — frontend entry. Omit it (and delete `app.tsx`, `components/`, `hooks/`, `lib/`) for a headless plugin.
- `room.skills` — skill directories (defaults to `skills/`, one skill per folder containing `SKILL.md`).
- `room.name` and `room.description` — display name and short summary.
- `room.branding` — required; specify `icon` (built-in icon name or relative compact SVG) or `logo.light` (plus optional `logo.dark`) as relative `.svg`, `.png`, or `.webp` paths.
- `engines.room` — Cloudroom app version range (optional).
- `engines.roomPluginSdk` — minimum plugin SDK floor (scaffold: `>=0.6.58`). Newer compatible SDK versions in the same major continue to load the plugin.
- `dependencies` — third-party runtime packages your code imports that Cloudroom does not shim. `room-cli plugin build` bundles them into `dist/`, and Git installs resolve `dependencies` alone — placing runtime imports in `devDependencies` will break Git installs.
- `devDependencies` — typechecking and build-only packages, including `@cloudroom-dev/plugin-sdk` (0.6.58) and host-shimmed packages.

Run `room-cli plugin build` before publishing. It generates `dist/server.js` + `server.meta.json` and `dist/app.js` / `app.css` / `app.meta.json`, stamping SDK version, artifact format version, plugin identity, and build metadata for managed installs.

## Store listing

Keep `room.description` to one crisp sentence (under ~140 chars) and expand on it in `PLUGIN_OVERVIEW.md` (aim for 700–1800 chars; hard limit 4000). The submission to the public marketplace requires the file and allows standard Markdown only (headings, lists, emphasis, code, blockquotes, links — no raw HTML, images, tables, footnotes, or task lists). Skip a top-level `#` title and avoid repeating `room.description` verbatim since the listing page renders both above it.

## Types & API reference

After `npm install`, full SDK declarations live at:

```
node_modules/@cloudroom-dev/plugin-sdk/bundled-types/room-plugin-sdk.d.ts      # backend
node_modules/@cloudroom-dev/plugin-sdk/bundled-types/room-plugin-sdk-app.d.ts  # frontend
```

AI services caveat: Cloudroom rejects the npm types' `complete` and `transcribe` functions at install time. Declare `kinds` with a `room.host` entry instead, as covered in the `plugin-authoring` skill.

Keep the SDK pin in sync with your installed Cloudroom:

```
room-cli plugin types          # sync this plugin's SDK surface to the running Cloudroom
room-cli plugin types --check  # fail in CI if out of sync
```

Ask Cloudroom to help build or extend plugins — the `plugin-authoring` skill documents the complete API with examples. Source: <https://github.com/davidondrej/cloudroom>.
