# Contributing & Adding New Plugins

## Local Setup

Clone the repository and enable the pre-push verification hook:

```sh
git clone https://github.com/jordnlvr/cloudroom-plugins.git
cd cloudroom-plugins
git config core.hooksPath .githooks
```

## Day-to-Day Edit & Reload Loop

Each plugin lives in its own top-level folder (`room-plugin-*`):

```sh
cd room-plugin-thread-activity   # or room-plugin-project-palette / room-plugin-project-autosort

npm ci
npx tsc --noEmit
node --experimental-strip-types --test lib/*.test.ts server.test.ts   # omit server.test.ts if absent
room-cli plugin build
room-cli plugin reload <plugin-id>
room-cli plugin logs <plugin-id>
```

For live-reload while editing UI components:

```sh
room-cli plugin dev
```

## Adding a New Plugin to This Repository

1. **Scaffold inside the repo root:**
   ```sh
   room-cli plugin new <plugin-id>
   ```
   Choose a plugin ID that does not collide with existing entries in Cloudroom's community catalog (`room-cli plugin search ""`).
2. **Add required Store metadata in `package.json`:**
   - `"license": "MIT"` + a `LICENSE` file in the plugin directory.
   - `"bbMarketplace": { "category": "<category>" }` (e.g., `thread-content`, `themes-and-appearance`, `thread-management`).
   - Short `room.description` under ~140 characters.
3. **Write a Store-compliant `PLUGIN_OVERVIEW.md`:**
   - 700–1,800 characters (max 4,000), UTF-8, `##` headings only (no `#` title, no tables, no raw HTML, no images).
   - Keep `PLUGIN_OVERVIEW.md`, `README.md`, and `skills/<plugin-id>/SKILL.md` in sync with actual surfaces and settings.
4. **Register the plugin in repo infrastructure:**
   - Add an entry to `.cloudroom/plugins.json`.
   - Add the folder to `.github/workflows/ci.yml`, `.github/dependabot.yml`, `.githooks/pre-push`, and `README.md`.
5. **Release with a prefixed semver tag:**
   ```sh
   git tag -a "<plugin-id>/v0.1.0" -m "Release <Display Name> v0.1.0"
   git push origin "<plugin-id>/v0.1.0"
   ```
   Never move or retag a published tag—Cloudroom pins each installed tag to its exact commit SHA. Ship fixes as a new patch version.
