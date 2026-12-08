---
name: quick-macros
description: Create, update, pin, describe, and inspect reusable composer macros synced with Cloudroom Snippets.
---

# Quick Macros

Quick Macros sits directly on top of Cloudroom's built-in **Snippets** plugin, adding a zero-shift floating hover ribbon, live trigger autocomplete (`!`, `;`, or `::`), custom hover descriptions, usage ranking, and 1-click send.

## Inspect macros & settings

```sh
room-cli quick-macros status --json
```

Returns every loaded personal and team snippet, its trigger keyword, pinned state, custom hover description (`description`), resolved hover note (`definition`), usage count, and active plugin settings (`prefix`, `showHoverRibbon`, `autoOpenOnTrigger`, `defaultAction`, `insertMode`, `showAllSnippets`).

## Create, update, pin, or delete macros

Manage the underlying synced snippets with `room-cli snippets`:

```sh
room-cli snippets create --name "Code Review" --keyword "!review" --text "Review the current diff for bugs, edge cases, and missing tests."
room-cli snippets update <id> --name "Code Review" --keyword "!review" --text "Updated instructions..."
room-cli snippets pin <id>
room-cli snippets unpin <id>
room-cli snippets delete <id>
```

Keep keywords lowercase and prefixed with the user's configured trigger prefix (`!` by default, or `;` / `::`).

## Set custom hover descriptions

Set a crisp 1-line hover summary shown in the Quick-Fire Ribbon and Command Deck without altering the prompt body:

```sh
room-cli quick-macros describe "!review" "Audit current diff for bugs, security risks, and missing tests."
room-cli quick-macros describe "!review" --clear
```

## Load the Starter Pack

Install the 5 built-in starter macros (`!review`, `!ship`, `!plain`, `!plan`, `!fix`) using the active trigger prefix. Existing user snippets with matching keywords are never overwritten:

```sh
room-cli quick-macros starter-pack --json
```

## Configure settings from the terminal

```sh
room-cli plugin config quick-macros set triggerPrefix ";"
room-cli plugin config quick-macros set defaultAction "send"
room-cli plugin config quick-macros set showHoverRibbon true
```
