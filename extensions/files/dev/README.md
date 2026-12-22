# Dev harness

Runs the panel and the editor tab in a normal browser, without Muxy, against
`mock-muxy.js`: a stand-in `window.muxy` with a synthetic ~20k-entry repository
(a wide `node_modules`, 40 source folders, a 3,000-line `src/big.js` whose
HEAD version differs at the top and bottom), simulated IPC latency, absolute
`file.changed` payloads like the real host, and the permission errors the host
returns for undeclared permissions.

## Interactive

```bash
npm run dev
# http://localhost:5173/dev/panel.html
# http://localhost:5173/dev/editor.html?surface=tab&file=src/big.js
```

Query parameters: `latency=<ms>` (default 2), `theme=light`,
`surface=tab&file=<path>` for the editor, `pane=<id>` to simulate a second tab,
`title=<text>` and `cwd=<folder>` for the focused terminal's title and folder.

`window.__mock` exposes the in-memory files (`files`, `dirs`), `emit(name,
payload)`, `changed(rel)`, `flood(count)` (an `npm install`-style burst of
`file.changed` events), `setData(data)`, `focus(bool)`, `opened` (tabs the
page asked to open), and `calls` and `pending` (host calls made and under way).

These pages don't have the inline scripts of `panel/*.html`, which start the
first host calls early. `bench-run.mjs` below opens the real pages.

## Benchmarks

Benchmark production bundles, not the dev server. `bench-run.mjs` opens the real
pages in WebKit, each time in a fresh context with uncached assets as in Muxy,
and prints medians. Given several builds, it takes turns between them:

```bash
npm run build
# Playwright is not a dependency: point PLAYWRIGHT at a copy that has WebKit.
PLAYWRIGHT=<path> node dev/bench-run.mjs dist,<other dist> 15 "^open panel"
```

The last argument is a filter: `open …` measures opening a page, `do …` an
interaction. Times are milliseconds from document start.

To measure by hand instead:

```bash
npm run bench:build                     # -> bench-dist/
npx vite preview --outDir bench-dist --port 4802
```

Then, in the page's console (or `agent-browser eval`):

| Call | Measures |
| --- | --- |
| `__bench.load()` | time to the first tree row / editor line |
| `__bench.expand("node_modules/")` | click-to-children for a 300-entry folder |
| `__bench.walk(500)` | arrowing through the tree, expanding every folder |
| `__bench.scroll()` | frame times scrolling the whole tree |
| `__bench.flood(2000)` | main-thread cost of a `file.changed` burst |
| `__bench.type()` | keystroke-to-frame latency in the editor |
| `__bench.openFile("README.md")` | click on a file to the host being asked for its tab |
| `__bench.switchFiles([…])` | showing other files in the same editor tab |
| `__bench.milestones()` | steps of opening the page: first row, line, colors |

To benchmark with every folder open, seed the panel's memory and reload:

```js
localStorage.setItem(`muxy.files.tree:${__mock.ROOT}`,
  JSON.stringify({ expanded: [...__mock.dirs.keys()].filter(Boolean).map((d) => d + "/") }));
```
