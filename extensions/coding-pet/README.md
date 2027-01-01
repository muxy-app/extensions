# Coding Pet

A pet that floats over your workspace and reacts to your coding agents: the terminal
cat, or any pet from [Petdex](https://petdex.dev).

![The pet and its picker](public/assets/screenshots/screenshot-1.png)

## Moods

| Mood | When | The cat |
|---|---|---|
| idle | nothing is running | breathes and blinks, with a blinking cursor |
| working | an agent is busy | bustles while its cursor types |
| waiting | an agent needs you | hops, with "?" |
| happy | an agent just finished | jumps, with a heart |
| sleeping | quiet for five minutes | closes its eyes and dozes, with "z z" |

A Petdex pet plays the matching animation from its sprite sheet instead.

When an agent needs you or finishes, a label above the pet names it and its
project. Muxy reports one agent per worktree, the busiest.

## Playing with it

- **Drag** the pet to move it; it stays where you leave it.
- **Click** it to make it react. While an agent is waiting, a click jumps to
  that agent's terminal instead.
- Hold **Shift** as you let go of a drag to throw it. It falls and bounces; click
  it in flight to keep it up, or drag it to stop it.
- **Right-click** it for the menu.

Clicks pass through to the terminal everywhere except on the pet and its label.

## Menu

| Entry | What it does |
|---|---|
| Choose pet… | Picks a pet for all projects, or another one for the current project |
| Size… | Small, Medium, Default, Large or Huge |
| Show… | One pet for all projects, one per busy worktree (up to five), or one that only follows the current project |
| Do not disturb | The pet dozes: no labels, hops or extra pets |
| Tuck at the edge | Half the pet peeks from the nearest side. It comes out on hover, on a click or while an agent is waiting. Drag it away to untuck it |
| Hide pet | Closes it; **Coding Pet: Show / Hide Pet** brings it back |

The command palette has **Coding Pet: Show / Hide Pet** and
**Coding Pet: Choose Pet**.

## Petdex pets

The picker searches the Petdex gallery and previews the pet you select. Petdex
pets are fan art submitted by users, and none are bundled here. The terminal cat
is the default, and the fallback when a pet cannot be loaded.

Muxy asks before the first request to `assets.petdex.dev` (the pet list) and
before the download command runs. Choose **Allow & Remember** to be asked once.
Sprites are cached in `~/.cache/muxy-coding-pet` on the current project's server.
On macOS and Linux this needs `curl` and `base64`; on Windows it uses PowerShell and
`curl.exe`, which Windows includes.

## Permissions

| Permission | Why |
|---|---|
| `agents:read` | read agent status, which drives the mood |
| `agents:write` | jump to a waiting agent's terminal on click |
| `projects:read`, `worktrees:read` | name the project and worktree, and follow the current project |
| `panels:write` | show, hide and move the pet, and open the picker and menu |
| `storage:read`, `storage:write` | remember the pet, position and menu choices |
| `commands:exec` | download a sprite with `curl` and read it with `base64`, because Muxy's web requests return text only |

Events: `agent.status`, `notification.posted`, `panel.opened`, `panel.closed`
and `project.switched`.

## Develop

```sh
npm install
npm test         # unit tests for the modules in src/shared
npm run build    # dist/: the pages, the bundled background script and the manifest
```

Load the built folder, then reload it after each build:

```sh
muxy extension load .            # loads disabled
muxy extension enable coding-pet
muxy extension reload coding-pet
muxy extension logs coding-pet --lines 50
```

`npm run dev` serves the pet page in a browser; add `?mood=waiting` to preview a
mood.

The background script (`src/background.js`) tracks agents and settings and sends
`extension.pet.state` to the pet pages, which animate and move the pet.
