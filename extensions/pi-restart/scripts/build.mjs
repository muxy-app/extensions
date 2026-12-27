// Muxy loads dist/ when it exists. Copy the manifest, inline the shell script
// into the command script, and copy the listing assets.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const dist = path.join(root, "dist");

fs.rmSync(dist, { recursive: true, force: true });
fs.mkdirSync(path.join(dist, "scripts"), { recursive: true });
fs.mkdirSync(path.join(dist, "assets"), { recursive: true });

fs.copyFileSync(path.join(root, "package.json"), path.join(dist, "package.json"));

const shell = fs.readFileSync(path.join(root, "scripts", "restart-idle.sh"), "utf8");
const template = fs.readFileSync(path.join(root, "scripts", "restart-all.js"), "utf8");
const marker = '/*__RESTART_SHELL_SCRIPT__*/ ""';
if (!template.includes(marker)) throw new Error("restart-all.js is missing the shell script marker");
const built = template.replace(marker, JSON.stringify(shell));
fs.writeFileSync(path.join(dist, "scripts", "restart-all.js"), built);

for (const name of fs.readdirSync(path.join(root, "assets"))) {
	const from = path.join(root, "assets", name);
	if (fs.statSync(from).isFile()) {
		fs.copyFileSync(from, path.join(dist, "assets", name));
	}
}

console.log("built", path.relative(process.cwd(), dist));
