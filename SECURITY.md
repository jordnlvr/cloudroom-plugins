# Security Policy

## Cloudroom Plugin Trust Model

Cloudroom plugins execute as full-trust code inside the user's local Cloudroom server and app shell. All plugins in this repository:

- Make **no external network requests** and require **no API keys, tokens, or external accounts**.
- Validate every RPC, CLI, and external status-file boundary with strict schemas (`zod`) and reject path traversal, symlinks, and malformed identifiers before touching CSS or disk.
- Keep optional external worker feeds (`thread-activity`) disabled (`off`) by default so fresh installs perform zero filesystem I/O.

## Reporting a Vulnerability

Please report security issues privately using GitHub's **Report a vulnerability** button under the repository's **Security** tab (or open a minimal issue requesting private contact without posting exploit details publicly).
