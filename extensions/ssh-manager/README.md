# SSH Manager for Muxy

SSH Manager is a right-side Muxy panel for organizing connections as **Workspace → Project → SSH Connection**. The workspace is optional; connections without one appear under **No workspace**. It includes search, favorites, tags, notes, duplication, last-used ordering, safe command copying, and terminal launching on macOS and Linux. Connecting switches to the saved Muxy workspace and project when they still exist, then opens a terminal and runs the system `ssh` command. If a linked project or workspace was removed, SSH Manager opens the terminal in the current Muxy project when one is active. The extension does not install software on the destination host.

Terminal tabs opened by SSH Manager are labeled `🔐 SSH · connection name` so they are easy to identify. The label identifies the tab as an SSH session; it does not report whether the remote connection is currently active.

The top-bar icon opens an **Open sessions** view that lists SSH Manager terminals across projects. Click **Go to terminal** to focus one. **Disconnect** asks for confirmation, focuses the SSH pane, sends `exit` and Enter, then closes its terminal tab after a short wait. If another program is active in that pane, it may receive `exit`; Muxy may ask again before closing a tab with a running process. Switch to **Saved connections** to manage and launch connections. SSH Manager remembers the tab IDs it opens in the encrypted vault, so the list does not depend on Muxy showing a renamed pane title. The list updates every few seconds while open and has a manual **Refresh** button.

An optional **Remote start directory** on each connection runs a safely quoted `cd` after SSH login, then starts an interactive shell in that directory. Absolute paths, relative paths, and paths beginning with `~/` are supported. If the directory does not exist or cannot be entered, SSH prints the error and closes that session.

## Security

The complete vault is serialized and encrypted with AES-256-GCM before it reaches Muxy extension storage. The master key is derived with PBKDF2-HMAC-SHA-256 using a random 128-bit salt and 600,000 iterations. Each save uses a fresh 96-bit GCM IV. The master password is kept only in the extension's running background process so reopening the panel does not ask again. It is cleared when you click **Lock**, disable or reload the extension, or quit Muxy. Screen lock is not detected by the extension API.

Passwords and key passphrases are never included in SSH commands. For password authentication, the extension detects the destination password prompt in the new terminal and sends the saved password. Muxy asks for terminal reading and typing permission. Saved passwords can be shown or copied from the unlocked vault. Host, user, port, identity-file path, and ProxyJump details are reused from the saved connection, including a separate jump-host key when specified. Private-key contents are never accepted or stored; only identity-file paths are stored. Backups are the same authenticated encrypted envelope used for storage.

Losing the master password makes the vault unrecoverable. Back up the exported `.sshvault` file securely.

## Permissions

- `storage:read` — read the extension's encrypted vault envelope.
- `storage:write` — save, import, re-encrypt, or reset that envelope.
- `tabs:write` — open a Muxy terminal tab with the safely quoted SSH command after an explicit click. Muxy asks for runtime consent because a startup command is used.
- `panels:write` — open the SSH Manager panel from its top-bar button or command palette command.
- `panes:read` — identify the new terminal and detect its password prompt.
- `panes:write` — send the saved password to that terminal.
- `projects:read` — list Muxy workspaces and projects in the connection editor.
- `projects:write` — switch to the saved project and, when set, workspace before opening its terminal.

No filesystem, shell-execution, network, Git, notification, or clipboard permission is requested. Clipboard operations use the panel's standard browser clipboard API.

## Development

Requires Node.js 20 or newer.

```sh
npm install
npm test
npm run build
npm run check
```

Muxy loads `dist/`. In Muxy, open **Settings → Extensions**, choose **Load Unpacked**, select this directory, and enable SSH Manager. Click the SSH Manager icon in the top bar, or run **SSH Manager: Open** from the command palette. After vault creation or unlock, the panel opens to **Open sessions**; choose **Saved connections** and click **Add** to create a connection. Click **Reload** after rebuilding. The built-in sidebar remains available.

## Scope

Version 1 intentionally does not import `~/.ssh/config`. It supports password and identity-file metadata, key passphrases, and ProxyJump details, but never stores private-key contents.
