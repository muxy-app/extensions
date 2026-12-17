# agent-ids

A Muxy extension that shows the coding agent in each terminal tab, and the agent's conversation ID.

After a Muxy server restart, it can also resume the agents. It types the resume command into the pane where an agent ran, only when you select **Resume selected**.

![The Agents tab, with example data](assets/screenshot-1.png)

## Use

1. Run the command **Agent IDs: Show agents**. The **Agents** tab opens.
2. The first scan asks you to allow one shell command. Select **Allow & Remember** (see [The scan prompt](#the-scan-prompt)).
3. Select **Refresh** to scan again.
4. After a Muxy server restart, the tab lists the agents that ran before it. See [Resume after a server restart](#resume-after-a-server-restart).

The page shows one heading and one table for each project and each worktree. Panes that are not in a tab list go under the heading **Other terminals**. The table has one row for each terminal pane, in tab and pane order.

| Column | Content |
|---|---|
| Tab | The tab number and title. A tab with more than one pane shows "(pane 2 of 3)". |
| Folder | The working folder of the pane. |
| Agent | Claude Code, Codex, or empty. |
| Conversation ID | The ID that `claude --resume <id>` or `codex resume <id>` uses. |
| ID source | Where the ID comes from (see below). An ID from a session file follows the agent. An ID from a lock file follows the agent while it runs (checked with codex-cli 0.167.0). The page can resume both. An ID from the command line is the one that the agent started with, so it can be old. It has a muted color, the summary line counts it apart, and it is never resumed. |
| Note | Why a row has no agent or no ID. If a pane has more than one agent, the note shows each agent with its ID, the ID source and its own note. |

## The scan prompt

Muxy asks before it runs the scan command. Select **Allow & Remember**.

While the Agents tab is closed, the background script of the extension runs the same command. It keeps the list of running agents current (see below). Muxy remembers only **Allow & Remember**. After a one-time **Allow**, Muxy can ask again each time the background script scans. If you select **Cancel** in such a prompt, or nobody answers it in 60 seconds, the background script stops scanning until you open the Agents tab again.

If you select **Deny & Remember**, Muxy also refuses the scan of the Agents tab, with no prompt. To scan again, remove that rule in Muxy: Settings, Extensions, Permission rules.

The tab shows a hint about this under the Resume commands list.

Muxy also asks before the extension types into a terminal. See [What is typed](#what-is-typed).

## Resume after a server restart

A restart of the Muxy server ends the agents that run in its terminals. Muxy then opens a new terminal in the place of each ended pane. The new pane has a new ID. It keeps its tab and its place in the tab.

The extension saves which agent ran in which place. After a restart, the Agents tab shows the section **Saved before the restart**. It has one line for each saved agent that is on offer: an agent whose pane a restart renewed. A line that can be resumed has a tick box. It is ticked at first, unless the list was not kept current before the restart (see [A list that was not kept current](#a-list-that-was-not-kept-current)). Select **Resume selected** to type the resume command for each ticked line. Select **Dismiss** to remove a line from the list.

Before the first restart, open the Agents tab once. The background script starts to scan only after that. Also add a row to the Resume commands list for each config folder that your agents use (see below), while the agents run.

### What is saved

The list is in the storage of the extension on this computer, under the key `saved-agents`. For each agent it has:

- the tab ID, the place of the pane in the tab, and the pane ID,
- the Muxy session number of the terminal, and the ID of the computer,
- Claude Code or Codex, the conversation ID, and the ID source,
- whether the agent was in the starting folder of its pane (yes, no or unknown),
- the config folder, as you wrote it in the Resume commands list,
- the state (running or offered), the renewed pane of an offered agent, and the time of the last scan,
- for an offered agent, whether the list was kept current before the restart.

The list also has the number of the Muxy data file and the ID of the computer that it belongs to, a short mark of the scan command (a hash), and the IDs of the panes that scans saw, each with its place.

It has no project folder, no command line and no conversation text.

The Agents tab updates the list at each scan. While the tab is closed, the background script updates it:

- Muxy sends the events `agent.status`, `pane.created` and `pane.closed`. Each event asks for a scan. There is at most one scan in 30 seconds.
- A check runs 5 minutes after the last scan or check. It scans if the list has a running agent.
- The background script runs the scan command only after the Agents tab ran a scan with the same command. Before that, it does not run it.

Muxy runs each scan on the server of the project on screen. If that is another computer, for example in an SSH project, a scan of the background script reads the Muxy data of that computer. The background script ignores such a scan and leaves the list as it is. The scan of the Agents tab finds none of its panes in that data, so it records nothing (see [Limits](#limits)).

A scan that does not know the ID of this computer (Muxy does not say it) records nothing, and the tab offers nothing.

If the scan of the Agents tab gives another computer ID than the one of the list, or reads another Muxy data file, the list starts again, empty. Muxy makes a new computer ID, for example, when its file `sessions/catalog.json` is missing or can't be read.

### When a saved agent stays and when it is dropped

An agent stays in the list while it runs. Each scan updates it.

After a restart, the scan finds a new pane in the place where the agent ran, and the new pane has no agent. The agent is then offered for that pane.

An offered agent stays in the list while its new pane is free. A scan that fails, or that cannot tell what a pane runs, changes nothing.

A saved agent is dropped from the list:

- when you resume it, or select **Dismiss**,
- when its pane later runs something, for example a program that you start in it,
- at the next restart, because the pane is renewed again and gets another ID,
- when its tab closes, or the place of its pane is gone,
- when it ends normally in its own pane: the scan finds that same pane, still with its ID, and it has no agent,
- when its pane was not renewed but moved: another pane that the extension saw first in another place is now in this place, for example after you close a pane before it,
- when its own pane moved to another place in the tab and has no agent now, or another conversation, for example after a split put a new pane before it. While the scan cannot tell what that pane runs, the agent stays as it is, and it is not offered,
- when its conversation runs in another pane, for example when you resumed it by hand,
- when its Codex agent holds more than one conversation lock, as after `/new` or `/resume` inside Codex (see [Codex conversation ID](#codex-conversation-id)).

### A list that was not kept current

The background script scans only a list that has the mark of its scan command. Each scan of the Agents tab sets the mark. The mark is missing after an update of the extension that changed the scan command, and after you refused the prompt of the background script or did not answer it. Until the Agents tab scans again, the background script does not scan, and an agent that you closed on purpose can stay in the list as running.

When the Agents tab puts an agent on offer from such a list, its line starts unticked, with the note "The list was not kept current before the restart." You can still tick it.

### When a row can't be resumed

A line that can't be resumed has no tick box that works. Its Note column says why:

| Note | Meaning |
|---|---|
| `Muxy has not saved this pane yet. Select Refresh in a few seconds.` | The scan has no pane in this place yet. |
| `The saved Muxy data puts this pane in a different tab. Select Refresh in a few seconds.` | The open tabs put the pane in another tab than the saved Muxy data, so its place is not sure. |
| `Muxy did not save this pane yet. Select Refresh in a few seconds.` | The saved Muxy data does not have the pane yet, so its place is not sure. |
| `On another computer.` | The agent ran on another computer. |
| `No conversation ID.` | The saved agent has no valid conversation ID. |
| `This ID can be old, so it is not resumed.` | The ID came from the command line, not from a session file or a lock file. |
| `The agent was in a different folder than the pane.` | The scan compares the working folder of the agent with the starting folder of its pane, from the saved Muxy data. A line can be resumed only if they are the same. This note also shows when the scan could not tell. |
| `Its config folder is not in Resume commands.` | No usable row has the config folder of the agent. |
| `Something is running in this pane.` | The terminal of the pane runs a program, or a shell that the scan does not know. |
| `The scan could not tell whether this pane is free. Select Refresh.` | The scan sees no process in the terminal of this pane yet. |

When a run skips a ticked line, the status line shows the note that the check just before the typing gave the line, or one of these two:

| Note | Meaning |
|---|---|
| `The pane changed. Select Refresh.` | The check just before the typing failed, or it did not give the same agent, in the same pane, as resumable. A pane that runs something at the check also gives this note: its agent is no longer on offer. |
| `Muxy could not type into this pane.` | Muxy refused the text. If you refused typing, or the scan of the check, in Muxy's prompt, the run types nothing more, and each line after it gets this note too. |

If the extension could not remove a typed agent from the list, the status line says so. If its line shows again, select **Dismiss**.

### Resume commands

The list under the tables says which command resumes an agent, by the config folder that the agent runs with. The config folder of Claude Code is `CLAUDE_CONFIG_DIR`, or `~/.claude`. The config folder of Codex is `CODEX_HOME`, or `~/.codex`. The scan reads these values from the environment of the agent.

The list has these rows at first:

| Config folder | Command |
|---|---|
| `~/.claude` | `claude --resume {id}` |
| `~/.codex` | `codex resume {id}` |

If you start an agent through a wrapper that sets another config folder, add a row for that folder. For example:

| Config folder | Command |
|---|---|
| `~/.claude-work` | `work-claude --resume {id}` |

`{id}` is replaced by the conversation ID. Rules for the list:

- A folder starts with `/` or `~/`, or is `~`.
- The command contains `{id}`.
- The command is one line.
- Each folder is listed once.
- The list has at most 64 folders, and the folders have at most 64 KiB of text in all.

Select **Add folder** to add a row, and **Remove** to remove one. Select **Save** to keep a change. A list that breaks a rule is not saved, and the tab shows the error. The tab shows "No resume command for this config folder." in the Note column of a running agent that has no usable row. Add the row while the agent runs. A row that you add after the restart does not match an agent that was saved without one.

At resume time the extension finds the row by the folder text that was saved with the agent, and uses the command that the row has now.

### What is typed

Nothing is typed until you select **Resume selected**. Nothing is typed in the background, at a restart, or when you only open the tab. The first time, Muxy asks you to allow typing into a terminal. Select **Allow & Remember**. After a one-time **Allow**, Muxy asks again for each pane. If you select **Cancel** or **Deny & Remember**, the run types nothing more.

For each ticked line, one pane at a time, in the order of the list:

1. Muxy shows the tab of the pane.
2. The extension scans again.
3. It types only if the new scan gives the same saved agent (same tab, place and conversation ID) as resumable, for the same pane, the open tabs and the saved Muxy data agree on the tab of that pane, and that pane's terminal runs only its shell.
4. It types the command of the row, with the conversation ID, and Enter. It presses no other key and reads no screen.

If Muxy says that the pane is not on screen yet, the extension sends the same text again, up to 10 tries in all, 0.3 seconds apart. It types into a pane at most once in a run.

Right after it types into a pane, the extension removes that agent from the list, if it is still on offer. When the run ends, the extension switches back to the Agents tab and scans again. The lines that you unticked stay unticked. The status line shows "Resumed N of M." and one line for each skipped agent, with its note.

The command is the template and the ID. The extension does not restore the options that the agent started with, such as the model.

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

Codex, in this order:

1. The lock file that the agent holds open. See [Codex conversation ID](#codex-conversation-id). This ID follows the agent while it runs (checked with codex-cli 0.167.0), and it can be resumed.
2. The ID after `codex resume` on the command line. This is a launch-time ID. It can be old, because the agent can change to another conversation after it starts. The page shows it, but never resumes it. The page uses it only if the scan knows every option after `resume`. With `--last`, Codex resumes another conversation, so the page shows no ID. After `codex fork`, the ID on the command line is not the new conversation, so the page shows no ID.

If no source gives an ID, the row shows a note.

## Codex conversation ID

A running `codex` holds open a lock file for its conversation: `<CODEX_HOME>/thread-writer-locks/<id>.lock`. `<id>` is the conversation ID.

The scan lists the files that the agent holds open, with `/usr/sbin/lsof`. It keeps the names of the form `<CODEX_HOME>/thread-writer-locks/<id>.lock`, where `<id>` is a UUID. A Codex agent can hold more than one lock. The ID that the scan uses is the one whose lock also has a marker: a file with the same ID as its name in `<CODEX_HOME>/tui-thread-reference-capabilities/`. The scan only checks that the marker exists. It never opens it. In one test on 2026-12-04, with codex-cli 0.167.0, a plain `codex` held two locks, and only the lock of the conversation had a marker.

`CODEX_HOME` comes from the environment of the agent: its `CODEX_HOME` value if that is one absolute path, else `.codex` in its `HOME`. The scan resolves it to a real path, because `lsof` gives real paths.

An ID from a lock gets the ID source **lock file**. If no lock has a marker, or more than one has, or the scan does not know `CODEX_HOME`, or `lsof` gives no answer, the scan has no lock ID. Then the row shows the ID on the command line, if there is one (muted, and never resumed). Else the row shows one of these notes, and it can't be resumed:

| Case | Note |
|---|---|
| No lock has a marker | `No ID on the command line. Type /status in Codex to see the ID.` |
| More than one lock has a marker | `This Codex agent holds more than one conversation lock, so the scan cannot tell which conversation it is in.` |
| The scan does not know `CODEX_HOME` | `The scan does not know the Codex home folder of this agent, so it cannot find the conversation lock.` |
| `lsof` gives no answer | `The scan could not list the files that this Codex agent holds open, so it cannot find the conversation lock.` |

The scan does not look for a lock of an agent that was started with `codex fork`.

The scan does not use the conversation files that Codex has open: one Codex server can have the conversations of several terminals.

After `/new` or `/resume` inside Codex, Codex holds the lock of the new conversation. For a while it also keeps the lock of the conversation that it left (in tests with codex-cli 0.167.0, from under a minute to 18 minutes or more). While it holds both, the row shows the note for more than one lock, and the saved list drops this agent, so a restart in that time does not offer it. When the old lock goes, the next scan saves the new conversation.

## What the scan reads

The scan is one fixed shell command, `exec /usr/bin/env -i HOME="$HOME" MUXY_DIR="${MUXY_DIR-}" /usr/bin/perl -e '<program>' 2>/dev/null`. `env -i` starts Perl with only `HOME` and `MUXY_DIR`, so Perl startup variables such as `PERL5OPT` and `PERL5LIB` cannot load other code. The build makes it from `src/collect.pl` and puts its text into the page unchanged. Muxy asks for it one time. The page and the background script run it with the same text. The program also reads the folder list of the Resume commands on its standard input, so the list does not change the text. The program sends only short records with fixed fields to the page. It sends no folder, no command line and no file content. The only part of a file name that it sends is the ID of a Codex lock file. It sends no environment value except `MUXY_SESSION_ID` and `MUXY_SERVER_ID`. It sends process IDs only for agents. Codex commands that open no conversation, such as `codex exec`, are not agents. The scan has a list of these commands for codex-cli 0.167.0. A command that is not in this list, or that is in an unusual place on the command line, shows as an agent. With each agent it sends the process ID of the agent that started it, directly or through such a command. For the session of each agent it sends what the Muxy server sees there: Claude Code, Codex, another program, or no answer that the scan can use. For each agent it also sends:

- the number of the row of the Resume commands list that has the config folder of the agent, or none,
- `yes`, `no` or `unknown`: was the agent in the starting folder of its pane,
- for a Codex agent, the conversation ID of its lock file, or the reason that it has none.

For each terminal with a process of your user, it finds `idle` or `busy`. The state is per terminal: all processes of your user in the terminal count. A terminal is idle only when its shell is in the foreground and no other process is. The shell is the process that `muxy-server` started in the terminal, if it is one of `sh`, `bash`, `zsh`, `fish`, `dash`, `ksh`, `mksh`, `tcsh`, `csh`, `nu`, `elvish`, `xonsh` and `pwsh`. Anything else is busy. A program of another user in the foreground (for example under `sudo`) also makes the terminal busy.

The scan sends the state for the session of the terminal. It gets that session from the Muxy values of a process in the terminal. If it finds one session in two terminals, or two sessions in one terminal, it sends `busy` for these sessions. The shell of a Muxy 2.5.0 terminal has no Muxy values: only the programs that the shell starts have them. So a terminal with only a shell has no session that the scan can see. For these terminals the scan asks the Muxy server for its live sessions, with `muxy session list --json`, through the server's own `muxy` program. It asks only a server that has a terminal with no Muxy values, only when these terminals are idle, no session is in two terminals and no terminal has two sessions, and only when exactly one `muxy-server` of your user has the profile of that server, from any app path. A `muxy-server` of your user whose profile the scan cannot read (one outside an app bundle, or without exactly one `--socket` argument) stops this for every server. The scan asks before it reads the process list a second time, right after it asks the same server about its agents, if it does. A terminal with no Muxy values gets `idle` only when every such terminal of that server is idle, and their number equals the number of live sessions with no terminal found. These terminals and the server must be the same in both process lists. The server must also see no agent in these sessions: such an agent has the Muxy values of another pane. If the scan asked the server about its agents with `activity list`, and that answer failed or could not be used, the scan cannot check this, and it sends nothing for these sessions. The scan then sends `idle` for each of these sessions. Otherwise it sends nothing for them.

It reads:

- `desktop-state.json` in `$MUXY_DIR`, `~/Library/Application Support/Muxy 2` and `~/Library/Application Support/Muxy Dev`, up to 2 MiB. From this file it sends only the pane map: the pane ID, the tab ID, the computer ID and the terminal session ID of each terminal pane. It sends a number for each Muxy folder, not the folder path. It also reads the starting folder of each pane (`starting_directories`). It uses it only inside the program, to compare it with the working folder of an agent.
- The key `server` in `sessions/catalog.json` of the same Muxy folder, up to 16 MiB. This is the ID of this computer.
- The process list from `/bin/ps`: process ID, parent, process group, foreground group, user, terminal, start time and program path.
- The exact arguments and environment of each process of your user in a Muxy terminal, through the `sysctl` value `KERN_PROCARGS2`, and the exact start time of each process with a Claude session file, through `KERN_PROC_PID`. It reads them again later, to find changes. It reads the same values of each `muxy-server` process of your user, in both process lists, and uses only the program path and the arguments. It uses them only to find `claude`, `codex` and `node` processes, to get the Muxy values and the config folders, and to get the role and the launch-time ID of each Codex agent. A `node` process counts only if it has a valid Claude session file. These values stay inside the program.
- The Claude session file `<config>/sessions/<pid>.json` of each `claude` and `node` process in a Muxy terminal, up to 64 KiB. It sends only the conversation ID, and only after it checks the ID, the `kind` and the `pid` in the file.
- The files that each agent process holds open, from one `/usr/sbin/lsof -a -n -P -w -p <pid> -F fn` call for each agent. The program uses the names for two things: the working folder of the agent, and the Codex lock file (see [Codex conversation ID](#codex-conversation-id)). It checks that the marker of a lock exists with `lstat`, and never opens it.
- The folder list of the Resume commands, on standard input, as JSON: at most 64 folders and 64 KiB. A larger list, a list that is not valid, or an entry that is not a string is read as an empty list. The program resolves each folder to its real path (`~` starts at `$HOME`), and does the same for the config folder of each agent.
- The output of `muxy server status --json`, `muxy activity list --json` and `muxy session list --json`, from the `muxy` program in the app bundle of the `muxy-server`. `activity list` runs for each server that started a terminal with an agent. `session list` runs only in the case above, for a server with a terminal that has no Muxy values. The scan sets `MUXY_DIR` for these commands to the folder in the `--socket` argument of that server. From `activity list` it uses only the session and the provider of each agent. From `session list` it uses only the ID and the status of each session. That output also has folder paths, and the scan sends none of them. `activity list` can start a Muxy server. So `activity list` and `session list` run only after `server status`, which never starts one, found the server. `server status` runs at most one time in a scan for each pair of `muxy` program and profile. While these commands run, the `muxy` program uses Muxy's own lock files.

The program reads a file only if its folder is not a symlink and the file is a regular file, not a symlink. A folder path that has a `.` or `..` part is not used. It checks the file type before it opens the file. It checks again on the opened file. If that is not the same regular file of the size limit or less, it closes the file and does not read it. It reads at most one byte more than the size limit, to find a file that grew.

After the file reads, the program reads the process list and the arguments of each agent again. If the parent, the start time, the terminal, the foreground state, the program, the arguments, the environment, the session file result or the Codex lock result changed, or the process left its Muxy terminal, the page does not use that process.

The page also gets the projects, panes and tabs from Muxy, and shows the project names, tab titles and working folders. It reads the saved list and the Resume commands from the storage of the extension. Muxy sends complete records, so these also have fields that the page does not use, such as a project logo. The page itself uses no network. The `muxy` program uses the local socket of the Muxy server. Muxy itself writes a line to its extension audit log for each scan.

## Permissions

The extension asks for nine permissions:

| Permission | Why |
|---|---|
| `agents:read` | The background script subscribes to the `agent.status` event. The event asks for a scan. The extension does not read the list of agents. |
| `commands:exec` | Run the scan command, from the page and from the background script. |
| `panes:read` | List the terminal panes: their folders and their tabs. This permission also allows reading the screen of a terminal, after a prompt. The extension does not read any screen. |
| `panes:write` | Show the tab of a pane, and type the resume command into it. Only after you select **Resume selected**. |
| `projects:read` | Read the project names. |
| `storage:read`, `storage:write` | Keep the saved list and the Resume commands in the storage of the extension. Muxy keeps this storage after you uninstall the extension. It has pane IDs, Muxy session numbers and conversation IDs. |
| `tabs:read` | List the tabs, also to find the tab that is active when you select **Resume selected**. |
| `tabs:write` | The command action `openTab` needs it. After a resume run, the extension also uses it to switch back to the Agents tab. This permission also allows opening, closing and renaming tabs. The extension does none of these. |

`panes:write` allows more than the extension uses. The extension calls only `panes.send` and `panes.focus` (and `tabs.switchTo`, with `tabs:write`). These calls are only in `src/resume.js`. Only the page imports that file, and the page calls it only when you select **Resume selected**. The extension uses no key-press call: the text that it types ends with a carriage return, which is Enter. It does not close, split, move, detach or restart panes, does not read a screen, and does not open, close or rename tabs. The test `test/safety.test.js` checks the permission list and these rules.

## Limits

- The scan needs the `muxy activity list` command (tested with Muxy 2.5.0).
- macOS only. The scan needs `/usr/bin/perl` with the `JSON::PP` module, `/bin/ps` and `/usr/sbin/lsof`. macOS 27.0.1 has Perl and `ps` (tested 2026-11-25, Perl 5.34.1). `lsof` is present on macOS 27.2.1 (checked 2026-12-06). Without `lsof`, the scan finds no Codex lock and does not know the working folder of any agent, so no saved agent can be resumed. Apple can remove Perl from a later macOS version.
- macOS does not show the environment of Apple programs to other processes. Claude Code and Codex are not Apple programs.
- Muxy runs the scan on the server of the project where you open the tab. If you open the tab in an SSH project, Muxy sends the scan to that computer over its SSH connection. If that computer has no Muxy panes, the scan stops before it reads the processes. In any case no pane matches, and the page asks you to open the tab in a project on this computer.
- The background script scans on the server of the project on screen. When that is another computer, the extension ignores the scan, so the list is not kept current while you work in that project.
- Only panes on this computer. A pane whose terminal runs on another computer shows "This terminal runs on another computer."
- A new pane can show "Muxy did not save this pane yet". The page reads again one time. If the note stays, select Refresh.
- An agent in a second terminal inside a pane (tmux, screen, `script`) is not shown. This includes `claude --worktree --tmux`.
- A Codex agent has a resumable ID only if the scan finds exactly one lock with a marker (see [Codex conversation ID](#codex-conversation-id)).
- After `/new` or `/resume` inside Codex, a restart before Codex lets go of the old conversation lock does not offer that agent.
- Resume works only for panes on this computer, and only for a pane that Muxy renewed in the same tab and the same place after a restart.
- A terminal with a shell that the scan does not know counts as busy, so its saved agent can't be resumed.
- On Muxy 2.5.0, a terminal with only a shell is idle only by the count in [What the scan reads](#what-the-scan-reads). If one terminal of the server with no Muxy values is busy, if two `muxy-server` processes have the same profile, if a `muxy-server` has no profile that the scan can read, or if the numbers differ, the scan sends nothing for these terminals, and their saved agents are not offered.
- A program that is not an agent, started by hand with the Muxy session ID of another pane (for example from a copied environment), can make the scan read a busy terminal as idle. The scan cannot detect this.
- The idle check cannot see text that you typed at the prompt of a shell but did not run. The resume command is then added after that text.
- **Apply Proxy** and **Remove Proxy** in Muxy restart a terminal: its pane gets a new ID in the same place. The tab can then offer the agent of that pane, with no server restart.
- A network folder that does not answer can make the scan wait. The scan stops after 20 seconds.
- Resume types the command of the Resume commands list and the conversation ID. It does not restore the options that the agent started with.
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
