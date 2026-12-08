## Give important updates a place to land

Dispatch puts short attention slips inside Cloudroom when a thread needs input, a turn fails, a watched thread finishes, or an agent sends a result that needs you. Each slip has a desk serial, a short summary, and a link to its thread when available. Requests for input and failures appear ahead of completions and informational pings.

## Watch the work you want to hear about

Watch a thread for its next completion. Dispatch creates the completion slip and clears the watch in one step. Threads started by Cloudroom's built-in Loops plugin can also produce completion slips. You can pause automatic alerts for a set time while still receiving explicit CLI and agent pings. Acknowledged slips stay in recent history.

## Send an update from a thread

Use `room-cli dispatch send` to write a slip, or ask an agent to use `dispatch_notify` for a decision, failure, or handoff. Use a dedupe key to update an existing pending slip when the same issue changes. You can list and clear slips, watch a thread, or mute automatic alerts from the CLI.
