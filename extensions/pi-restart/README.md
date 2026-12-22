# pi-restart

Restart [pi](https://pi.dev) in every idle Muxy terminal tab at once.

![pi-restart command picker](assets/screenshot-1.png)

Press **⌘⌥R** (or run **pi: Restart idle tabs** from the command palette), confirm, and the extension:

- finds every live Muxy session,
- skips tabs that have no `pi` screen open,
- skips tabs where `pi` is busy (its interrupt hint is showing),
- skips the session you ran it from,
- quits `pi` with `/quit`, waits for the shell prompt, and relaunches `pi --continue` in the same directory.

The restart uses the Muxy CLI (`muxy session …`) instead of switching tabs, so hidden tabs are reached and the window does not flip through them. Per-tab results are written to `/tmp/pi-restart-all.log`.

## Requirements

- The Muxy CLI installed from **Muxy → Install CLI** (or available at a standard path), so the extension can list and drive sessions.
- `bash` on your `PATH`/system (macOS and Linux).

## Permissions

- `commands:run-script` — run the extension's command script.
- `commands:exec` — run `/bin/bash` to drive `muxy session` commands.
- `notifications:write` — start, completion, and failure notices.

No file, git, project, tab, or pane permissions are requested.
