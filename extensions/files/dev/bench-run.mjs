// Opens the production pages (dist/) in WebKit the way Muxy does: `muxy`
// injected at document start, assets served with `no-store`, one fresh page
// per open. Prints medians. Several builds (comma-separated) take turns, so
// noise on the computer reaches all of them alike.
//
//   PLAYWRIGHT=<path to a playwright package> \
//     node dev/bench-run.mjs [dist,other-dist] [runs] [filter regex]

import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { basename, extname, join, resolve } from "node:path";
import { createRequire } from "node:module";

const [dist = "dist", runs = "15", filter = ""] = process.argv.slice(2);
const builds = dist.split(",").map((path) => resolve(path));
let root = builds[0];
const { webkit } = createRequire(import.meta.url)(process.env.PLAYWRIGHT ?? "playwright");
const MIME = { ".html": "text/html", ".js": "application/javascript", ".mjs": "application/javascript", ".css": "text/css", ".wasm": "application/wasm", ".json": "application/json" };
const CSP =
  "default-src 'self' data: blob:; script-src 'self' data: blob: 'unsafe-inline' 'unsafe-eval'; style-src 'self' data: blob: 'unsafe-inline'";

let requests = [];
const server = createServer(async (req, res) => {
  const path = new URL(req.url, "http://x").pathname;
  try {
    const body = await readFile(join(root, path));
    requests.push({ path, bytes: body.length });
    res.writeHead(200, { "Content-Type": MIME[extname(path)] ?? "application/octet-stream", "Content-Length": body.length, "Cache-Control": "no-store", "Content-Security-Policy": CSP });
    res.end(body);
  } catch {
    res.writeHead(404).end();
  }
});
await new Promise((done) => server.listen(5193, "127.0.0.1", done));

const PANEL = "/panel/index.html";
const editor = (file, extra = "") => `/panel/editor.html?surface=tab&file=${file}${extra}`;
const material = () => localStorage.setItem("muxy.files.icon-theme", "material");
const expanded = (count) => `localStorage.setItem("muxy.files.tree:" + __mock.ROOT, JSON.stringify({
  expanded: [...__mock.dirs.keys()].filter(Boolean).slice(0, ${count}).map((dir) => dir + "/") }))`;
const mode = (value) => `localStorage.setItem("muxy.files.markdown-mode", "${value}")`;

const OPENS = [
  ["panel", PANEL],
  ["panel prompt-title", `${PANEL}?title=dev@devbox:~/project`],
  ["panel terminal in src", `${PANEL}?cwd=src`],
  ["panel material", PANEL, material],
  ["panel 60 open folders", PANEL, expanded(60)],
  ["import", "/panel/import.html"],
  ["editor notes.txt", editor("notes.txt")],
  ["editor data.json", editor("src/data.json")],
  ["editor tool.ts", editor("src/tool.ts")],
  ["editor native.cpp", editor("src/native.cpp")],
  ["editor big.js", editor("src/big.js")],
  ["editor huge.js", editor("src/huge.js")],
  ["markdown rich", editor("docs/long.md")],
  ["markdown preview", editor("docs/long.md"), mode("preview")],
  ["image", editor("docs/img/banner.png")],
];
const ACTIONS = [
  ["expand node_modules", PANEL, () => __bench.expand("node_modules/")],
  ["expand after hover", PANEL, () => __bench.expand("node_modules/", { hover: 100 })],
  ["open file", PANEL, () => __bench.openFile("README.md")],
  ["walk", PANEL, () => __bench.walk(50)],
  ["walk material", PANEL, () => __bench.walk(50), material],
  ["scroll all open", PANEL, () => __bench.scroll(), expanded(2000)],
  ["scroll material", PANEL, () => __bench.scroll(), `${expanded(2000)};(${material})()`],
  ["flood", PANEL, () => __bench.flood(4000), expanded(400)],
  ["switch files", editor("src/tool.ts"), () => __bench.switchFiles(["src/module-1/file-1.js", "src/module-1/file-2.js", "src/native.cpp", "src/big.js"])],
  ["type big.js", editor("src/big.js"), () => __bench.type()],
  ["type huge.js", editor("src/huge.js"), () => __bench.type()],
  ["type rich", editor("docs/long.md"), () => __bench.type()],
];

const browser = await webkit.launch();
const mock = resolve(import.meta.dirname, "mock-muxy.js");
const bench = resolve(import.meta.dirname, "bench.js");

async function open(url, seed) {
  const context = await browser.newContext({ viewport: url.startsWith(PANEL) ? { width: 320, height: 900 } : { width: 1000, height: 900 } });
  const page = await context.newPage();
  page.on("pageerror", (err) => console.error("page error:", err.message));
  await page.addInitScript({ path: mock });
  if (seed) await page.addInitScript(seed);
  await page.addInitScript({ path: bench });
  requests = [];
  await page.goto(`http://127.0.0.1:5193${url}`);
  await page.waitForFunction(() => __bench.quiet(300));
  return { page, context };
}

function medians(samples) {
  const out = {};
  for (const key of new Set(samples.flatMap(Object.keys))) {
    const values = samples.map((s) => s[key]).filter((v) => typeof v === "number").sort((a, b) => a - b);
    if (values.length) out[key] = +values[values.length >> 1].toFixed(1);
  }
  return out;
}

const wanted = ([name]) => new RegExp(filter).test(name);
async function compare(name, count, url, seed, measure) {
  const samples = builds.map(() => []);
  // The first round warms the browser and the disk cache.
  for (let i = 0; i <= count; i += 1) {
    for (const [index, build] of builds.entries()) {
      root = build;
      const { page, context } = await open(url, seed);
      const sample = await measure(page);
      if (i > 0) samples[index].push(sample);
      await context.close();
    }
  }
  builds.forEach((build, index) => console.log(`${name} [${basename(build)}]`.padEnd(38), JSON.stringify(medians(samples[index]))));
}

for (const [name, url, seed] of OPENS.map(([n, ...rest]) => [`open ${n}`, ...rest]).filter(wanted)) {
  await compare(name, Number(runs), url, seed, async (page) => {
    const js = requests.filter((r) => /\.m?js$/.test(r.path));
    return { ...(await page.evaluate(() => __bench.milestones())), requests: requests.length, jsKB: js.reduce((sum, r) => sum + r.bytes, 0) / 1024 };
  });
}
for (const [name, url, action, seed] of ACTIONS.map(([n, ...rest]) => [`do ${n}`, ...rest]).filter(wanted)) {
  await compare(name, Math.ceil(Number(runs) / 3), url, seed, (page) => page.evaluate(action));
}
await browser.close();
server.close();
