# agent-ids

A Muxy extension that shows the coding agent in each terminal tab, and the agent's conversation ID.

Version 0.1.0 only reads. It types nothing into terminals, and it does not resume agents.

![The Agents tab, with example data](assets/screenshot-1.png)

## Use

1. Run the command **Agent IDs: Show agents**. The **Agents** tab opens.
2. The first scan asks you to allow one shell command. Select **Allow & Remember**.
3. Select **Refresh** to scan again.

The page shows one heading and one table for each project and each worktree. Panes that are not in a tab list go under the heading **Other terminals**. The table has one row for each terminal pane, in tab and pane order.

| Column | Content |
|---|---|
| Tab | The tab number and title. A tab with more than one pane shows "(pane 2 of 3)". |
| Folder | The working folder of the pane. |
| Agent | Claude Code, Codex, or empty. |
| Conversation ID | The ID that `claude --resume <id>` or `codex resume <id>` uses. |
| ID source | Where the ID comes from (see below). An ID from a session file follows the agent. Other IDs can be old: they have a muted color, and the summary line counts them apart. |
| Note | Why a row has no agent or no ID. If a pane has more than one agent, the note shows each agent with its ID, the ID source and its own note. |

## How a pane gets its agent

Muxy gives each terminal the environment values `MUXY_SESSION_ID` and `MUXY_SERVER_ID`. The scan reads these values for each `claude` and `codex` process. A process joins a pane only if:

- its `MUXY_SESSION_ID` is the session of the pane in the saved Muxy data, and
- its `MUXY_SERVER_ID` is the computer ID of the pane's project, and that ID is the ID of this computer, and
- it is below a `muxy-server` process, in the terminal (tty) that Muxy started. A process in a second terminal inside the pane, for example in tmux, can have the Muxy values of another pane, so it does not count, and
- it is in the foreground of that terminal. An agent that you suspended with Ctrl+Z does not count.

The Muxy values can also come from another pane, for example if you restore its environment by hand. So the scan also asks the Muxy server that owns the terminal, with `muxy activity list`. The server looks at the foreground programs of each of its terminals. The page shows the agents of a pane only if the server sees one of them, as the same program (Claude Code or Codex), in the session of the pane. If it does not, or does not answer, the row shows a note and no agent. If the scan finds one session in two terminals, or two sessions in one terminal, these panes show a note and no agent. If it finds a Claude Code or Codex process in the foreground of a terminal where no program has a session value, it does not know the pane of that process. It then does not use the answers of that server that name this kind of agent, and the rows show a note.

If a value is missing, or the saved data puts the pane in a different tab, the row shows a note and no ID. If two Muxy data files on this computer have different saved data for the same pane, the row also shows a note and no ID.

An agent is a screen program and the child screen programs of the same kind below it. A Codex screen program inside a Claude Code agent is a second agent. A Claude Code process that has no valid session file, such as `claude -p` or a wrapper, counts only if the terminal has no other agent.

## Where the IDs come from

Claude Code: the session file `<config>/sessions/<pid>.json`, if its `kind` is `interactive`, its `pid` is the process ID, and the file is not older than the process. The scan compares the two times to the microsecond. The file must also have the start time of the process. An older file, or one with another start time, is from an earlier process that had the same process ID. Claude Code leaves the start time out if it cannot read it; the page then does not use the file. The scan reads the file two times, and does not use the agent if the result changed. Claude Code writes the file a moment after it changes the conversation, so a scan in that moment can show the previous ID. `<config>` is `CLAUDE_CONFIG_DIR`, or `~/.claude` if it is not set. The scan does not use the command line of Claude Code. The format of the file is not documented. On 2026-12-01, with Claude Code 2.1.333, the scan and the documented command `claude agents --json` gave the same ID for 13 of 13 sessions. If two processes of one agent have session files with different IDs, the row shows no ID and a note.

Codex:

The ID after `codex resume` on the command line. This is a launch-time ID. It can be old, for example after `/new` in Codex. The page uses it only if the scan knows every option after `resume`. With `--last`, Codex resumes another conversation, so the page shows no ID. After `codex fork`, the ID on the command line is not the new conversation, so the page shows no ID.

If Codex has no ID on the command line, type `/status` in Codex to see the ID. The page does not use the conversation files that Codex has open: one Codex server can have the conversations of several terminals, and after `/new` the previous file stays open for some time (between 31 and 62 seconds in one test on 2026-11-30, codex-cli 0.167.0).

If no source gives an ID, the row shows a note.

## What the scan reads

The scan is one fixed shell command, `exec /usr/bin/env -i HOME="$HOME" MUXY_DIR="${MUXY_DIR-}" /usr/bin/perl -e '<program>' 2>/dev/null`. `env -i` starts Perl with only `HOME` and `MUXY_DIR`, so Perl startup variables such as `PERL5OPT` and `PERL5LIB` cannot load other code. The build makes it from `src/collect.pl` and puts its text into the page unchanged. Muxy asks for it one time. The program sends only short records with fixed fields to the page. It sends no command line, no file content, no file name and no environment value except `MUXY_SESSION_ID` and `MUXY_SERVER_ID`. It sends process IDs only for agents. Codex commands that open no conversation, such as `codex exec`, are not agents. The scan has a list of these commands for codex-cli 0.167.0. A command that is not in this list, or that is in an unusual place on the command line, shows as an agent. With each agent it sends the process ID of the agent that started it, directly or through such a command. For the session of each agent it sends what the Muxy server sees there: Claude Code, Codex, another program, or no answer that the scan can use.

It reads:

- `desktop-state.json` in `$MUXY_DIR`, `~/Library/Application Support/Muxy 2` and `~/Library/Application Support/Muxy Dev`, up to 2 MiB. From this file it sends only the pane map: the pane ID, the tab ID, the computer ID and the terminal session ID of each terminal pane. It sends a number for each Muxy folder, not the folder path.
- The key `server` in `sessions/catalog.json` of the same Muxy folder, up to 16 MiB. This is the ID of this computer.
- The process list from `/bin/ps`: process ID, parent, process group, foreground group, user, terminal, start time and program path.
- The exact arguments and environment of each process of your user in a Muxy terminal, through the `sysctl` value `KERN_PROCARGS2`, and the exact start time of each process with a Claude session file, through `KERN_PROC_PID`. It reads them again later, to find changes. It reads the same values of each `muxy-server` process of your user that started such a terminal, and uses only the program path and the arguments. It uses them only to find `claude`, `codex` and `node` processes, to get the Muxy values and the config folders, and to get the role and the launch-time ID of each Codex agent. A `node` process counts only if it has a valid Claude session file. These values stay inside the program.
- The Claude session file `<config>/sessions/<pid>.json` of each `claude` and `node` process in a Muxy terminal, up to 64 KiB. It sends only the conversation ID, and only after it checks the ID, the `kind` and the `pid` in the file.
- The output of `muxy server status --json` and `muxy activity list --json`, from the `muxy` program in the app bundle of each `muxy-server` that started a terminal with an agent. The scan sets `MUXY_DIR` for these two commands to the folder in the `--socket` argument of that server. From this output it uses only the session and the provider of each agent. `activity list` can start a Muxy server. So it runs only after `server status`, which never starts one, found the server. While it runs, the `muxy` program uses Muxy's own lock files.

The program reads a file only if its folder is not a symlink and the file is a regular file, not a symlink. A folder path that has a `.` or `..` part is not used. It checks the file type before it opens the file. It checks again on the opened file. If that is not the same regular file of the size limit or less, it closes the file and does not read it. It reads at most one byte more than the size limit, to find a file that grew.

After the file reads, the program reads the process list and the arguments of each agent again. If the parent, the start time, the terminal, the foreground state, the program, the arguments, the environment or the session file result changed, or the process left its Muxy terminal, the page does not use that process.

The page also gets the projects, panes and tabs from Muxy, and shows the project names, tab titles and working folders. Muxy sends complete records, so these also have fields that the page does not use, such as a project logo. The page itself uses no network. The `muxy` program uses the local socket of the Muxy server. Muxy itself writes a line to its extension audit log for each scan.

## Permissions

| Permission | Why |
|---|---|
| `tabs:read`, `panes:read`, `projects:read` | Read the tabs, the panes and the projects. |
| `tabs:write` | The command action `openTab` needs it. The extension opens only its own tab. |
| `commands:exec` | Run the scan command. |

The extension does not ask for `panes:write`, so it cannot type into a terminal.

## Limits

- The scan needs the `muxy activity list` command (tested with Muxy 2.5.0).
- macOS only. The scan needs `/usr/bin/perl` with the `JSON::PP` module, and `/bin/ps`. macOS 27.0.1 has them (tested 2026-11-25, Perl 5.34.1). Apple can remove Perl from a later macOS version.
- macOS does not show the environment of Apple programs to other processes. Claude Code and Codex are not Apple programs.
- Muxy runs the scan on the server of the project where you open the tab. If you open the tab in an SSH project, Muxy sends the scan to that computer over its SSH connection. If that computer has no Muxy panes, the scan stops before it reads the processes. In any case no pane matches, and the page asks you to open the tab in a project on this computer.
- Only panes on this computer. A pane whose terminal runs on another computer shows "This terminal runs on another computer."
- A new pane can show "Muxy did not save this pane yet". The page reads again one time. If the note stays, select Refresh.
- An agent in a second terminal inside a pane (tmux, screen, `script`) is not shown. This includes `claude --worktree --tmux`.
- A Codex agent that was not started with `codex resume <id>` has no ID on the page.
- The recognition by the Muxy server is best effort (see the Muxy documentation of AI agents). An agent that it does not recognize is not shown.
- The scan asks only a Muxy server that runs from an app bundle (`.app/Contents/MacOS`), because it runs the `muxy` program next to it. With another server, for example a development build, the rows show a note and no agent.
- If you change the Muxy values by hand (set the values of another pane, or remove them) for an agent, the scan usually shows a note and no agent. The agent can show in the wrong pane only in these cases:
  - You changed the values by hand in two or more terminals.
  - You changed them in one terminal, and the Muxy server sees the same kind of agent in the pane whose values you used, but the scan does not recognize that agent and no program in that pane shows its session. This can be an agent over SSH or in tmux, a program that reports itself to Muxy with OSC 7501, or a Claude Code that runs in Node.
- A Codex option that the scan does not know, `-i` or `--image` (these take more than one value), or `--last`, stops the use of the ID on the command line. The scan knows the options of codex-cli 0.167.0.
- The scan protects against a wrong ID, not against a program that already runs as your user. Two known gaps need such a program:
  - Muxy starts the scan command with `/bin/sh` in the environment of the Muxy server. If that environment has shell startup values, for example `SHELLOPTS` and `PS4`, the shell can run other code before `env -i` starts. The argv form of Muxy `exec` does not use a shell, but Muxy remembers a permission for that form by the program only. **Allow & Remember** for `/usr/bin/env` would then allow every `/usr/bin/env` command from this extension. The shell form is remembered for the exact script text, so the extension keeps the shell form.
  - Between the type check and the open, a program can replace a session or Muxy file with a FIFO or a device. The open does not wait, and the scan does not read the object, but the open itself can have an effect, for example it can wake a program that waits to write to a FIFO.
- An agent started from a shell that has `CLAUDE_CODE_CHILD_SESSION` writes no session file, unless `CLAUDE_CODE_FORCE_SESSION_PERSISTENCE` is also set. Its transcript file gets only metadata records, no new messages (measured with Claude Code 2.1.331 and 2.1.332 on 2026-11-25). This occurs, for example, when the Muxy server was started from inside a Claude Code session. For such an agent, the table shows no ID.

## Develop

```sh
npm test                                   # builds dist/, then runs the tests
muxy extension dev <this folder> --once    # loads the extension in Muxy
muxy extension run agent-ids show          # opens the Agents tab
node scripts/live-check.mjs <page-id>      # compares the open tab with ps and the session files
```

`muxy extension pages agent-ids` prints the page ID.

The folder name must be `agent-ids`, the same as the manifest name, or Muxy does not load the pages.
