import { cpSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const dist = join(root, "dist");

rmSync(dist, { recursive: true, force: true });
mkdirSync(join(dist, "src"), { recursive: true });
cpSync(join(root, "package.json"), join(dist, "package.json"));
cpSync(join(root, "page"), join(dist, "page"), { recursive: true });
cpSync(join(root, "assets"), join(dist, "assets"), { recursive: true });
for (const name of readdirSync(join(root, "src"))) {
  if (name.endsWith(".js") && name !== "collect.js") cpSync(join(root, "src", name), join(dist, "src", name));
}
const quote = (text) => `'${text.replaceAll("'", "'\\''")}'`;
const collector = readFileSync(join(root, "src", "collect.pl"), "utf8");
// env -i: Perl starts with only HOME and MUXY_DIR, so PERL5OPT, PERL5LIB and
// other startup variables cannot load code before the collector.
const script = `exec /usr/bin/env -i HOME="$HOME" MUXY_DIR="\${MUXY_DIR-}" /usr/bin/perl -e ${quote(collector)} 2>/dev/null`;
writeFileSync(join(dist, "src", "collect.js"), `export const COLLECT_SCRIPT = ${JSON.stringify(script)};\n`);
console.log("Built dist/");
