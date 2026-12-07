Keep the sidebar pointed at what is happening now. Project Autosort reorders your visible projects by live thread activity, so projects with running threads move to the top and idle ones sink to the bottom.

## What you get

- **Running first:** projects with active, starting, stopping or needs-input threads lead; the rest follow by last activity.
- **Promote fast, demote slow:** a project jumps up as soon as a thread starts, and stays there for a short cooldown (90 seconds by default) after it finishes, so it does not slide away just as you reach for it.
- **Respects your drag:** drag projects into your own order and Autosort pauses instead of undoing it. Resume whenever you like.
- **Pin to top:** right-click any project and choose **Pin to top (Autosort)**, or list names in settings. Pinned projects stay at the top, in your order.
- **Controls in the sidebar:** the Project Autosort popover in the sidebar footer shows the status and mode, and has **Sort now**, **Pause / Resume** and one-click unpin.
- **Two more modes:** most recently active thread, or most recently started thread.
- **Calm by design:** changes are debounced, one sort runs at a time, and the sidebar is only written when the order actually changes. Pinned and other sections stay where they are.

## How it works

The plugin reads your projects, open threads and sidebar order from Cloudroom, computes the new order locally and saves it to the sidebar's section order preference. Archived and hidden threads are ignored. It looks native in light and dark themes and adds no extra packages. Nothing leaves your machine and no account or API key is needed.

## For agents

The bundled skill teaches agents to check `room-cli project-autosort status`, sort on demand with `now`, pause or resume automatic sorting, and pin or unpin projects.
