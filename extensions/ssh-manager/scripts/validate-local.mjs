import { access, readFile, stat } from "node:fs/promises";
import { resolve } from "node:path";

const root = resolve(import.meta.dirname, "..");
const pkg = JSON.parse(await readFile(resolve(root, "dist/package.json"), "utf8"));
const required = [
  pkg.muxy.background,
  pkg.muxy.panels[0].entry,
  pkg.muxy.panels[0].icon.svg,
  pkg.muxy.marketplace.icon,
  ...pkg.muxy.marketplace.screenshots
];
if (pkg.name !== root.split("/").at(-1)) throw new Error("Package name must match directory");
if (JSON.stringify(pkg.muxy.permissions) !== JSON.stringify(["storage:read", "storage:write", "tabs:write", "panels:write", "panes:read", "panes:write", "projects:read", "projects:write"])) throw new Error("Unexpected permissions");
for (const file of required) await access(resolve(root, "dist", file));
const screenshot = await stat(resolve(root, "dist", pkg.muxy.marketplace.screenshots[0]));
if (screenshot.size > 3 * 1024 * 1024) throw new Error("Screenshot exceeds 3 MB");
const png = await readFile(resolve(root, "dist", pkg.muxy.marketplace.screenshots[0]));
if (png.readUInt32BE(16) !== 1600 || png.readUInt32BE(20) !== 1000) throw new Error("Screenshot must be 1600×1000");
console.log(`Local manifest validation passed (${required.length} assets checked).`);
