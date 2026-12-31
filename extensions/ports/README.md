# Ports

A [Muxy](https://muxy.app) extension that shows the TCP listening ports of the server your active project lives on: this Mac, grouped by Muxy project, or a remote Muxy server, with Docker containers named.

## Features

- **Live port list** — scans every 5 seconds, no manual refresh needed; switching project rescans straight away
- **Remote servers** — for a project on a Linux server the list is that server's listeners (`ss`), each port labelled with its Docker container when it has one; the header shows the server name
- **Project grouping** — ports are grouped by the Muxy project whose directory contains the process's working directory
- **App only filter** — hide ports not belonging to any Muxy project
- **Open in browser** — click a port number to open `http://localhost:<port>` (or `http://<server address>:<port>` for a remote server)
- **Stop processes** — kill individual ports, a whole project group, or all visible ports at once (`docker stop` for container ports)
- **Status bar & topbar** — quick toggle via `⌘⇧P` or the antenna icon

## How it works

`muxy.exec` runs on the server of the active project, so the background worker first asks that server what it is (`uname -s`, `hostname`). On macOS it runs `lsof -iTCP -sTCP:LISTEN` every 5 s and resolves each process's working directory with a second `lsof -d cwd` call. On Linux it runs `ss -tlnp` (with `sudo -n` when the server allows it, so root-owned services are visible) and maps each process to its container through its cgroup and `docker ps`. Remote ports are not matched to Muxy projects; they are shown as one group named after the server. Before stopping anything it checks that the active project is still on the server that was listed. Results are broadcast to the panel via extension events — the panel never executes shell commands itself, so the `lsof` consent prompt appears only once (at load time) and never steals focus from the UI.

## Permissions

- `commands:exec` — runs `lsof`/`ss`/`docker`, `kill`, and `uname`/`hostname` to identify the server
- `system:open` — opens a port in your browser (`app.openExternal`), on this Mac rather than on the server
- `panels:write` — registers the Ports panel
- `projects:read` — reads your Muxy project list for grouping

## Development

```bash
npm install
npm run build   # or: npm run dev
```

After rebuilding, click **Reload** in the Muxy Extensions modal to pick up changes.
