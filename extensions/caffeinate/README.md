# Caffeinate for Muxy

Keep your Mac awake from Muxy's top bar: for a set number of minutes or hours, until Muxy quits, or only while your AI agents are working. It uses macOS's built-in `caffeinate` command, so there is nothing else to install.

**macOS only for now.** Muxy also runs on Windows and Linux; support for them is planned. On those platforms the menu says so and offers the feedback link instead of sessions.

![Caffeinate menu](screenshots/menu.png)

## Session types

Only one session runs at a time. Starting a new one replaces the current one.

| Session | Keeps the Mac awake | Ends when |
| --- | --- | --- |
| **Minutes** | 5, 10, 15 … 55 minutes | The time runs out, you end it, or Muxy quits |
| **Hours** | 1–9, 10, 12 or 24 hours | The time runs out, you end it, or Muxy quits |
| **Until Muxy quits** | As long as Muxy is open | You end it, or Muxy quits |
| **While agents work** | While any agent is working or waiting for your input | You end it, or Muxy quits. When all agents go idle, the Mac may sleep after the idle buffer; it is kept awake again as soon as an agent starts working |

Agents are those Muxy tracks: Claude, Codex, OpenCode, Cursor, Copilot and others.

## Using it

- **Top bar:** click the cup icon to open the menu. The cup is filled while the Mac is being kept awake and outlined otherwise.
- **Current session:** while a session is running, the menu shows the time left (or agent status), an **Allow display sleep** checkbox and **End session**.
- **Allow display sleep:** keeps the system awake but lets the screen turn off. It can be changed during a session.
- **Command palette** (`Cmd+Shift+P`):

| Command | ID |
| --- | --- |
| Caffeinate: Keep awake until Muxy quits | `while-app` |
| Caffeinate: Keep awake while agents work | `while-agents` |
| Caffeinate: End current session | `end-session` |

From a terminal: `muxy extension run caffeinate <id>`, for example `muxy extension run caffeinate while-agents`.

## Settings

Open the menu and choose **Settings**.

| Setting | Values | Default |
| --- | --- | --- |
| Default session | Any session type above | 1 hour |
| Start when Muxy opens | On / off. Starts the default session on launch | Off |
| Agent idle buffer | Off, 30 seconds, 1, 2, 5 or 10 minutes. How long to stay awake after all agents go idle | 1 minute |
| Notify when sessions end | On / off | On |

## Notifications

- **Timed session ends:** "Caffeinate session ended: 25 minutes are up. Your Mac can sleep again."
- **Agents go idle** (after the buffer): "Agents went idle: Your Mac can sleep again. It stays awake again when an agent starts working."

Ending a session yourself does not send a notification.

## Quitting and restarting Muxy

- Quitting Muxy ends the session.
- If Muxy restarts and is back within 30 seconds, the session resumes. Timers continue from the time left.
- **Start when Muxy opens** applies after a quit, not after a restart.

## How it works

- Runs `caffeinate -i -d` (or `-i` alone with **Allow display sleep**), plus `-t <seconds>` for timed sessions and `-w <Muxy's process ID>` so it exits with Muxy.
- A background script owns the process, follows agent status, and checks every minute that `caffeinate` is still running.
- Commands run on the project's server. With a remote project open, `caffeinate` runs on that machine rather than your Mac.

## Permissions

| Permission | Why |
| --- | --- |
| `commands:exec` | Starts, checks and stops the `caffeinate` process. Muxy asks once; choose **Allow & Remember**. |
| `agents:read` | Reads agent status for **While agents work**. |
| `panels:write` | Opens the menu from the top bar and updates the cup icon. |
| `storage:read`, `storage:write` | Remembers the current session and your settings. |
| `notifications:write` | Tells you when a timed session ends or agents go idle. |
| `system:open` | Opens the GitHub issues page from **Send feedback**. |

## Feedback

Found a bug or want a feature? [Open an issue](https://github.com/sandip-mane/muxy-caffeinate/issues), or use **Settings → Send feedback** in the menu.

## Development

```bash
npm run build                # writes dist/
muxy extension dev .         # load, build and reload on save
```

Source is in `src/`: `background.js` (session logic) and `menu.html` (the top-bar menu).
