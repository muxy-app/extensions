// Copies dist/ into Muxy's extensions folder, backing up any previous install of the same name.
import { cpSync, existsSync, mkdirSync, readFileSync, renameSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const { name: ID } = JSON.parse(readFileSync("package.json", "utf8"));
const root = join(homedir(), "Library", "Application Support", "Muxy 2");
const target = join(root, "extensions", ID);
const backupDir = join(root, "extensions-backup");

if (!existsSync("dist/package.json")) {
  console.error("dist/ is missing. Run `npm run build` first.");
  process.exit(1);
}
if (existsSync(target)) {
  mkdirSync(backupDir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[-:T]/g, "").slice(0, 14);
  renameSync(target, join(backupDir, `${ID}-${stamp}`));
}
mkdirSync(target, { recursive: true });
cpSync("dist", target, { recursive: true });
console.log(`Installed to ${target}`);
console.log("Reload or enable the extension in Muxy: Settings -> Extensions. Extensions start disabled.");
