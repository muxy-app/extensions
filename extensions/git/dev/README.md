# Dev harness

Runs the panel, the diff tab, and the Create Pull Request form in a normal
browser against `mock-muxy.js`, a stand-in `window.muxy` with a synthetic
repository and simulated host latency.

```bash
npm run dev
# http://localhost:5173/dev/panel.html
# http://localhost:5173/dev/diff.html
# http://localhost:5173/dev/create-pr.html
# http://localhost:5173/dev/pr-browser.html
```

Query parameters: `changes=<n>` (default 40; over 4096 exercises the porcelain
fallback), `commits=<n>`, `prs=<n>`, `latency=<ms>` (commands), `host=<ms>`
(in-app calls), `forge=<ms>` (`gh` calls), `theme=light`, `conflicts=1`,
`op=merge`, `nopr=1` (no pull request for the branch), `saved=1` (a repository the
panel already resolved), `data=<json>` for the diff tab (for example
`{"source":"commit","hash":"abc"}`).

`window.__mock` exposes `state`, `calls` (host calls by name), `log` (the same
calls with their times), `seed(n)`, `changed(path)`, `flood(n)` (a burst of
`file.changed` events) and `opened` (tabs the page asked to open).

## Benchmarks

`dev/measure.mjs` loads production builds in WebKit, the engine Muxy uses on
macOS, and prints medians for page loads and interactions. It needs a
`playwright-core` install, which isn't a dependency of this package. Give it two
builds to compare them run by run:

```bash
npx vite build --outDir /tmp/before
npx vite build --outDir /tmp/after
PLAYWRIGHT_CORE=/path/to/node_modules/playwright-core \
  node dev/measure.mjs --dist=/tmp/before,/tmp/after --runs=9 --only="load diff"
```

`--only=<text>` filters by name, `--params=<query>` adds query parameters, and
`--browser=chromium` switches engines. Don't rely on Chromium numbers alone:
WebKit compiles `v`-flag regexes far slower, which is why `src/diff/regex-engine.js`
and `scripts/lazy-regex-probe.mjs` exist.

`node dev/serve-dist.mjs dist` serves a build with the mock. In a page's console,
`__bench` has the same measurements, such as `__bench.marks`,
`__bench.refresh(4000)`, `__bench.flood(2000)`, and `__bench.scroll()`.
