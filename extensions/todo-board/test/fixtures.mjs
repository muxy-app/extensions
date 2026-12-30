// Template literals always hold LF line breaks, whatever the checkout uses, so
// these stay exact on Windows too.

export const TODO = `# Project TODO

Things to do before the release.

- a plain bullet, not a card

- [ ] Untitled first task
- [x] Untitled done task
with a lazy note

## Now

* [ ] Refactor the parser
  - [x] Split line classification
  - [ ] Write the scanner
    - [ ] Nested deeper

  The scanner keeps every line it does not model.

* [ ] Document the format
some lazy continuation

* Plain item card

## Later
1. [ ] Ordered card
2) [ ] Another ordered card

Trailing prose of the lane.
`;

export const OBSIDIAN = `---

kanban-plugin: board

---

## Backlog

- [ ] Ship the board block #muxy @{2026-10-09}
- [ ] Write the docs #docs
	Mention the done lane.
- [ ] Fix \`#123\` regression [issue](https://example.com/123) ^block-id


## Doing

- [/] Parse the format #engine


## Finally

**Complete**
- [x] Pick a format
- [-] Use YAML instead


***

## Archive

- [x] 2026-01-01 Old card

%% kanban:settings
\`\`\`
{"kanban-plugin":"board","list-collapse":[false,false,false]}
\`\`\`
%%
`;

export const CRLF = "# Tasks\r\n\r\n## A\r\n- [ ] one\r\n  note\r\n- [ ] two\r\n\r\n## Done\r\n- [x] three";

export const FENCES = `# Notes

\`\`\`markdown
## Not a lane
- [ ] Not a card
\`\`\`

## Todo ##

Some words about this lane.

- [ ] Has code
  \`\`\`js
  - [ ] not a subtask
## not a lane either
  \`\`\`
  - [ ] real subtask

Prose between two cards.

~~~
- [ ] fenced prose
~~~

- [ ] Next card
### A level-3 heading
#### Another

***

## Done

- [x] Last
`;

export const NO_LANES = `# Shopping

- plain
- [ ] milk
  - [ ] oat
- [x] bread

Bye.
`;

export const LOOSE = `## Todo

- [ ] One

- [ ] Two
  with notes

- [ ] Three

## Done

- [x] Four

- [x] Five
`;

// Spacing, endings and blanks no editor would write twice the same way.
export const MESSY = [
  "\uFEFF## Todo\t\r\n",
  "- [ ] \n",
  "- [ ]\r\n",
  "-\n",
  "\n",
  "  \t\n",
  "\r\n",
  "+   [X]  padded  text  \n",
  "\t- [?] tab subtask\r\n",
  "123456789) ten\n",
  "* * *\n",
  "   ##   Odd # title  ##  \n",
  "##\n",
  " - a\n",
  "  - b\n",
  "\n\n\n",
  "lone \r return\r",
].join("");

export const FIXTURES = { TODO, OBSIDIAN, CRLF, FENCES, NO_LANES, LOOSE, MESSY };
