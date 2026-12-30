import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const dist = path.join(root, "dist");

fs.rmSync(dist, { recursive: true, force: true });
fs.mkdirSync(dist);
fs.copyFileSync(path.join(root, "package.json"), path.join(dist, "package.json"));
for (const folder of ["panel", "src", "assets"]) fs.cpSync(path.join(root, folder), path.join(dist, folder), { recursive: true });
