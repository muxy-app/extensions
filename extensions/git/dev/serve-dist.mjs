import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join, normalize, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const DEV = fileURLToPath(new URL(".", import.meta.url));
const TYPES = { ".html": "text/html", ".js": "application/javascript", ".css": "text/css", ".wasm": "application/wasm", ".svg": "image/svg+xml" };
const POLICY = "default-src 'self' data: blob:; script-src 'self' data: blob: 'unsafe-inline' 'unsafe-eval'; style-src 'self' data: blob: 'unsafe-inline'";
const INJECTED = '<head><script src="/__dev/mock-muxy.js"></script><script src="/__dev/bench.js"></script>';

export function serveDist(dist, port = 5183) {
  const requests = [];
  const server = createServer(async (request, response) => {
    const path = normalize(decodeURIComponent(new URL(request.url, "http://localhost").pathname));
    const dev = path.startsWith("/__dev/");
    try {
      let body = await readFile(dev ? join(DEV, path.slice(7)) : join(dist, path));
      if (!dev) requests.push({ path, bytes: body.length });
      if (extname(path) === ".html") body = body.toString().replace("<head>", INJECTED);
      response.writeHead(200, {
        "Content-Type": TYPES[extname(path)] ?? "application/octet-stream",
        "Cache-Control": "no-store",
        "Content-Security-Policy": POLICY,
        "Cross-Origin-Opener-Policy": "same-origin",
        "Cross-Origin-Embedder-Policy": "require-corp",
      });
      response.end(body);
    } catch {
      response.writeHead(404).end();
    }
  });
  return new Promise((done, fail) => server.once("error", fail).listen(port, "127.0.0.1", () => done({ requests, url: `http://localhost:${port}`, close: () => server.close() })));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { url } = await serveDist(resolve(process.argv[2] ?? "dist"), Number(process.argv[3] ?? 5183));
  console.log(`${url}/panel/index.html`);
}
