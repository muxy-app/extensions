import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { serveDist } from "./serve-dist.mjs";

const args = Object.fromEntries(process.argv.slice(2).map((arg) => arg.replace(/^--/, "").split("=")));
const runs = Number(args.runs ?? 15);
const dists = (args.dist ?? "dist").split(",").map((path) => resolve(path));
const { webkit, chromium } = await import(pathToFileURL(resolve(process.env.PLAYWRIGHT_CORE, "index.mjs")).href);

const PAGES = {
  panel: { path: "panel/index.html", size: [360, 800], done: "data" },
  diff: { path: "panel/diff-viewer.html?saved&changes=60", size: [1100, 800], done: "highlighted" },
  "diff-commit": { path: `panel/diff-viewer.html?saved&changes=60&data=${encodeURIComponent('{"source":"commit","hash":"abcdef1234567"}')}`, size: [1100, 800], done: "highlighted" },
  "pr-browser": { path: "modal/pr-browser.html?saved&prs=100", size: [860, 620], done: "detail" },
  "create-pr": { path: "modal/create-pr.html?saved", size: [520, 440], done: "data" },
};

const TASKS = {
  "refresh, 4000 changed": ["panel/index.html", [360, 800], ["refresh", 4000]],
  "refresh, 4000 unchanged": ["panel/index.html?changes=4000", [360, 800], ["unchanged"]],
  "unstage one of 4000": ["panel/index.html?changes=4000", [360, 800], ["unstageOne"]],
  "unstage all of 4000": ["panel/index.html?changes=4000", [360, 800], ["unstageAll"]],
  "filter 4000 changes": ["panel/index.html?changes=4000", [360, 800], ["filterChanges"]],
  "scroll 4000 changes": ["panel/index.html?changes=4000", [360, 800], ["scroll"]],
  "open History": ["panel/index.html", [360, 800], ["openTab", "History", ".history .commit-row"]],
  "scroll 1500 commits": ["panel/index.html", [360, 800], ["openTab", "History", ".history .commit-row"], ["historyScroll", 1500]],
  "open Pull Requests": ["panel/index.html", [360, 800], ["openTab", "Pull Requests", ".prs .pr-row"]],
  "open Runs": ["panel/index.html", [360, 800], ["openTab", "Runs", ".runs .pr-row"]],
  "diff: reveal file 20": ["panel/diff-viewer.html?saved&changes=60", [1100, 800], ["reveal", 20]],
  "diff: reveal file 20, highlighted": ["panel/diff-viewer.html?saved&changes=60", [1100, 800], ["reveal", 20, "[data-line] span[style], [data-line] span[class]"]],
  "diff: focus a file while dirty": [`panel/diff-viewer.html?saved&changes=60&data=${encodeURIComponent('{"source":"working"}')}`, [1100, 800], ["focusWhileDirty"]],
  "diff: unchanged refresh": ["panel/diff-viewer.html?saved&changes=600", [1100, 800], ["diffRefresh"]],
  "diff: switch style": ["panel/diff-viewer.html?saved&changes=60", [1100, 800], ["toggleStyle"]],
  "pr-browser: type 5 keys": ["modal/pr-browser.html?saved&prs=100", [860, 620], ["typeSearch", ".browser-search-input", "oauth"]],
};

const median = (values) => {
  const sorted = values.filter((value) => typeof value === "number").sort((a, b) => a - b);
  return sorted.length ? sorted[Math.floor(sorted.length / 2)] : null;
};
const round = (value) => (value === null ? null : +value.toFixed(1));
const medians = (rows) => Object.fromEntries([...new Set(rows.flatMap(Object.keys))].map((key) => [key, round(median(rows.map((row) => row[key])))]));
const withParams = (path) => `${path}${path.includes("?") ? "&" : "?"}${args.params ?? ""}`;

const browser = await (args.browser === "chromium" ? chromium : webkit).launch();
const servers = await Promise.all(dists.map((dist, index) => serveDist(dist, Number(args.port ?? 5183) + index)));

async function open(server, path, [width, height], fn) {
  const context = await browser.newContext({ viewport: { width, height } });
  const page = await context.newPage();
  page.on("pageerror", (error) => console.error("page error:", error.message));
  try {
    server.requests.length = 0;
    await page.goto(`${server.url}/${withParams(path)}`);
    return await fn(page);
  } finally {
    await context.close();
  }
}

async function load(server, { path, size, done }) {
  return open(server, path, size, async (page) => {
    await page.waitForFunction((name) => window.__bench.marks[name] !== undefined, done, { timeout: 5000 });
    await page.waitForTimeout(300);
    const marks = await page.evaluate(() => ({ paint: performance.getEntriesByName("first-contentful-paint")[0]?.startTime - window.__mock.startedAt, ...window.__bench.marks, execs: window.__mock.calls.exec }));
    return { ...marks, files: server.requests.length, kb: Math.round(server.requests.reduce((sum, entry) => sum + entry.bytes, 0) / 1024) };
  });
}

async function task(server, [path, size, ...steps]) {
  return open(server, path, size, async (page) => {
    await page.waitForFunction((diff) => window.__bench.marks[diff ? "highlighted" : "data"] !== undefined, path.includes("diff"), { timeout: 5000 });
    await page.waitForTimeout(250);
    let result;
    for (const [name, ...params] of steps) result = await page.evaluate(([fn, list]) => window.__bench[fn](...list), [name, params]);
    return typeof result === "number" ? { ms: result } : result;
  });
}

async function compare(name, fn) {
  if (args.only && !name.includes(args.only)) return;
  const rows = servers.map(() => []);
  for (let run = 0; run < runs; run += 1) for (const [index, server] of servers.entries()) rows[index].push(await fn(server));
  console.log(name);
  rows.forEach((list, index) => console.log(`  ${dists[index].split("/").at(-1).padEnd(12)}`, JSON.stringify(medians(list))));
}

for (const [name, page] of Object.entries(PAGES)) await compare(`load ${name}`, (server) => load(server, page));
for (const [name, steps] of Object.entries(TASKS)) await compare(name, (server) => task(server, steps));
await browser.close();
for (const server of servers) server.close();
process.exit(0);
