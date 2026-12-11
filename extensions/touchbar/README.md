# Muxy Touch Bar

Your Muxy coding agents on the MacBook Pro Touch Bar: which ones need you,
which are working, which have finished, and a tap to jump to any of them.

![The Control Strip item, and the full Touch Bar listing agents and projects](screenshots/screenshot-1.png)

## Use it

- A small item sits in the **Control Strip**, next to brightness and volume,
  whichever app is in front:
  - It turns **orange** with a speech bubble and a count when agents are
    waiting for an answer or a permission.
  - Otherwise it counts agents **working** (green bolt) and **finished**
    since you last looked (blue check). With every agent idle it shows the
    idle count.
- **Tap it** to open the full Touch Bar:
  - **Agents** (terminal icon): one button per agent, the one you used last
    first, in the order Muxy's own focus history has them; agents you haven't
    looked at lately follow, newest first. Agents that need you are orange,
    finished ones have a blue check, working ones a green bolt, and idle ones
    are dimmed. Each is named after
    its terminal's title (the tab's own name if you renamed it, otherwise the
    title the agent set, such as `Harmony`), next to its project's colour or
    icon. A terminal without a useful title is named after its project
    (`marunuc 2`; worktrees as `project·worktree`).
  - **Projects** (folder icon): one button per project with its counts, in
    the order you used them. A tap opens its agent that needs you, or else the
    one you used last.
  - Swipe to scroll. Tap an agent to jump to its terminal in Muxy.
  - **×** puts it away. It also closes by itself after 10 seconds without a
    touch, because while it's open it covers the Esc key.
- **Touch Bar: Show Agents** in the command palette opens the full bar.
  **Touch Bar: Restart Helper** restarts the helper.

### Settings

In **Settings → Extensions → touchbar**:

| Setting | Default | |
| --- | --- | --- |
| Show idle agents | on | Off leaves only agents that need you, finished or are working. |
| Open the Touch Bar when an agent needs you | off | Pops the full bar open for a few seconds when an agent starts waiting. Off by default because it covers Esc while open. |
| Close the full Touch Bar after (seconds) | 10 | 3 to 120. |

## How it works

Extensions are web code, and the Touch Bar is native AppKit, so the extension
ships a small helper, `helper/touchbar.swift`, as readable source.

1. When the extension starts, its background script runs one fixed shell
   script with `muxy.exec`. The script finds the extension's folder with
   `muxy extension status`, compiles the helper with `xcrun swiftc` into
   `~/Library/Caches/muxy-touchbar/` (the file's hash names the build, so an
   edit always rebuilds), and starts it in the background. Muxy asks once; choose
   **Allow & Remember**.
2. Once a second the helper runs `muxy activity list --json`, which takes about
   10 ms. Every 10 seconds it also runs `muxy project list --json` for names,
   colours and icons.
   - An agent **needs you** when Muxy reports it blocked or has an unread
     *Attention* event for it.
   - It has **finished** when it has an unread *Completed* event, until you
     look at it in Muxy.
   - Terminal titles are live: the background script listens for the app's
     `tab.updated` events and, a second after titles stop changing, saves them
     by pane to `~/Library/Caches/muxy-touchbar/titles.json`. A rename shows on
     the Touch Bar within about two seconds.
   - The app's `desktop-state.json` in Muxy's profile folder maps panes to
     sessions and holds `window.focus_history`, the order you used terminals
     in. Its own copy of the titles is used until a live one arrives; the app
     saves the file on layout and focus changes, not when a title changes.
     Nothing else maps a session to its title or last use. If a Muxy update
     changes that file, agents fall back to project names and newest first.
3. A tap runs `muxy session show <id>`, which selects the agent's tab, then
   brings Muxy to the front.
4. The helper quits when Muxy quits, when the extension is disabled or removed,
   or on a restart.

The Control Strip item and the full-width bar use private macOS calls from
DFRFoundation and NSTouchBar, the ones tools like MTMR and Pock use. Apple has
no public API for an app in the background to show anything on the Touch Bar.
The helper looks each call up at runtime and does nothing if one is missing, so
a future macOS can't make it crash.

## Permissions

| Permission | Why |
| --- | --- |
| `commands:exec` | Compile, start, restart, signal and stop the helper, and save terminal titles for it. It's the only command the extension runs: one fixed script, `LAUNCH_SCRIPT` in `background.js`, so Muxy can remember your answer. |

The extension and the helper make no network requests. The helper only runs the
`muxy` command line tool, and reads Muxy's `desktop-state.json` for terminal
titles.

### Notes for reviewers

- **`commands:exec`** runs one fixed script, `LAUNCH_SCRIPT` in
  `background.js`; only its environment changes between calls.
  - It finds this extension's folder with `muxy extension status`.
  - It compiles `helper/touchbar.swift` into `~/Library/Caches/muxy-touchbar/`,
    removes that folder's older builds, and starts the helper.
  - It waits until the helper has left the script's process group, because
    Muxy ends that group when the script exits.
  - The other actions signal the helper (`show`), stop it (`stop`), or write
    `titles.json` there (`titles`).
- **The helper** is readable Swift with no dependencies. It runs only the
  `muxy` command line tool:
  - `activity list`, `project list` and `extension status` to read state.
  - `session show` when you tap an agent.
- **Files it reads**: its own `titles.json`, and Muxy's `desktop-state.json`
  for pane-to-session mapping, titles and focus order. It writes nothing
  outside its cache folder.
- **Private APIs**: the Control Strip item and the full-width bar use
  DFRFoundation's `DFRElementSetControlStripPresenceForIdentifier` and
  `DFRSystemModalShowsCloseBoxWhenFrontMost`, plus NSTouchBar's
  `presentSystemModalTouchBar:placement:systemTrayItemIdentifier:` and
  `minimizeSystemModalTouchBar:`, and NSTouchBarItem's
  `addSystemTrayItem:` and `removeSystemTrayItem:`. They're looked up at
  runtime, and a missing one is skipped.
- No network requests, no `eval`, no WebSocket or HTTP server.

## Requirements and limits

- A Mac with a Touch Bar, and the Xcode command line tools (`xcrun swiftc`).
- The helper reads the local Muxy server. Agents in remote projects show if
  this Mac's server lists them.
- While the full bar is open it covers the Esc key; that's why it closes on its
  own.
- The Control Strip slot is about 64 points wide, so it shows at most two
  counts.

## Develop

```bash
muxy extension load ~/Repo/muxy-touchbar
muxy extension enable touchbar
muxy extension reload touchbar   # after editing background.js
```

After editing `helper/touchbar.swift`, run **Touch Bar: Restart Helper**, or
reload the extension; the changed file is recompiled.

- Logs: `muxy extension logs touchbar` for the background script,
  `~/Library/Caches/muxy-touchbar/helper.log` for the helper, and
  `build.log` beside it for compile errors.
- `screencapture -b bar.png` saves a picture of the Touch Bar.
- `npm run build` copies everything into `dist/` for publishing. Delete `dist/`
  afterwards, or Muxy loads it instead of your working files.
