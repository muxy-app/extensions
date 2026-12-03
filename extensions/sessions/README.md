# Sessions for Muxy

Checks whether you already have Muxy terminal sessions running and asks whether to
connect to one of them or create a new one.

- Run **Sessions: Connect or New** from the command palette, press `ctrl+opt+s`,
  or click the terminal icon in the top bar
- A picker lists every live session (name or folder, session ID, whether it is open in the app)
  with **New session** on top
- Picking a session shows it in a tab (`muxy session show`); picking **New session**
  creates a persistent session and shows it
- With no running sessions it just starts a new one
- When Muxy launches, the picker opens on its own (turn off with the **Show the session picker when Muxy launches** setting)
- **Sessions: New Session** skips the picker and creates a session straight away
- **Sessions: Rename Session** (`ctrl+opt+r`) renames a running session, like tmux's rename-session:
  it asks which one if you have several, then shows its current name to edit

## Naming new sessions

Settings → Extensions → sessions:

| Setting | Default | Does |
| --- | --- | --- |
| Name new sessions automatically | off | Off: you are asked for a name each time (empty means no name). On: the name is built from the two options below |
| Automatic name: use the current directory | on | Adds the folder of the terminal you are in, such as `demo-repo` |
| Automatic name: use the command | on | Asks for the command to run in the new session and adds it, such as `demo-repo · npm run dev` |

A session created from the launch picker has no folder context (background scripts can't see your panes), so it uses the CLI's default directory.

The name is set when the session is created. Muxy's extension API doesn't say which
terminal belongs to which session, so a session isn't renamed later as you run other commands.

Requires the `muxy` command line tool on your `PATH`.

## Install

In Muxy, open Settings → Extensions, choose Load Unpacked, and pick this folder.
