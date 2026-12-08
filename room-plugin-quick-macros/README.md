# Quick Macros

Zero-shift `!` command deck, hover quick-fire ribbon, live trigger autocomplete, custom hover descriptions, and 1-click send for [Cloudroom](https://cloudroom.dev), synced directly with Cloudroom's built-in **Snippets** plugin.

## Features

- **Zero-shift floating overlay:** Both the Hover Quick-Fire Ribbon and Full Command Deck render via `experimental_appOverlay` anchored directly above the `! Macros` composer button with a 10px transparent hover bridge—zero toolbar clipping and zero layout shift.
- **Live trigger autocomplete:** Type `!` (or `;` / `::`) anywhere in a new thread, active thread, side chat, or queued message composer to filter macros by keyword, title, or hover description.
- **Custom hover descriptions:** Add a crisp 1-line hover note per macro (stored in plugin KV, with automatic summary fallback), editable inline in the Command Deck, in Settings, or via CLI.
- **Optional 1-click Starter Pack:** Load 5 generic engineering macros (`!review`, `!ship`, `!plain`, `!plan`, `!fix`) whenever you start from zero or from Settings—existing snippets are never overwritten.
- **First-class Settings Studio:** Manage every macro, custom hover note, trigger prefix (`!` / `;` / `::`), hover ribbon toggle, auto-open toggle, and insert-vs-instant-send default right inside Cloudroom Settings.
- **Bundled agent skill & CLI:** Installing the plugin automatically teaches your agents `room-cli quick-macros` and `room-cli snippets`.

## Keyboard shortcuts

| Action | Default (`Insert`) | Default (`Instant send`) |
| --- | --- | --- |
| Move selection | `↑` / `↓` | `↑` / `↓` |
| Run default action | `Enter` (insert) | `Enter` (send) |
| Send immediately | `Ctrl+Enter` / `Cmd+Enter` | `Enter` |
| Insert into draft only | `Enter` / `Tab` | `Tab` / `Shift+Click` |
| Dismiss deck | `Esc` | `Esc` |

## CLI

```sh
room-cli quick-macros status --json
room-cli quick-macros describe "!review" "Audit current diff for bugs and missing tests."
room-cli quick-macros describe "!review" --clear
room-cli quick-macros starter-pack --json
```

## Install from source

Use Cloudroom v193 or newer:

```sh
npm ci
room-cli plugin build
room-cli plugin install .
```

Reload an already installed local copy after rebuilding with `room-cli plugin reload quick-macros`.

## Develop

```sh
npx tsc --noEmit
node --experimental-strip-types --test lib/*.test.ts server.test.ts
room-cli plugin build
```
