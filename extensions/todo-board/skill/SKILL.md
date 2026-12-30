---
name: todo-board
description: Read and edit the project's TODO.md kanban board. Use when adding, moving, ticking or describing tasks in TODO.md (or TASKS.md).
---

# TODO board

`TODO.md` is shown as a kanban board. The file is the only copy: edit it directly.

## Format

```markdown
## Todo

- [ ] A card #tag 📅 2026-01-31
  Notes are indented under their card.
  - [ ] A subtask

## Done

- [x] A finished card
```

- `## Title` is a lane. A list item under it is a card: `- [ ]` open, `- [x]` done, `- [-]` cancelled.
- Indented lines belong to the card above: notes, and `- [ ]` subtasks.
- Tags are `#word` (`#123` is not a tag). Due dates are `📅 YYYY-MM-DD`, `@{YYYY-MM-DD}` or `due:YYYY-MM-DD`.
- The done lane is the one with a `**Complete**` line under its heading, else the one titled Done, Complete, Completed, Finished, Closed or Shipped.

## Editing

- The user may be changing the board: read the file again just before each edit.
- Change only the lines concerned. Keep other text, frontmatter, code blocks and any `%% kanban:settings` block as they are.
- To finish a task, tick it **and** move it to the top of the done lane. To reopen it, untick it and move it out.
- Move a card together with all its indented lines.
- Reuse the lanes that exist; don't add or rename lanes unless asked.
