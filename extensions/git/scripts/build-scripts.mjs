import { copyFileSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { buildSync } from "esbuild";

const dist = resolve("dist");
const { muxy } = JSON.parse(readFileSync("package.json", "utf8"));

buildSync({
  entryPoints: muxy.commands.filter(({ action }) => action?.kind === "runScript").map(({ action }) => action.script),
  outbase: ".",
  outdir: dist,
  bundle: true,
  format: "iife",
  platform: "browser",
  target: "es2020",
  alias: { "@": resolve("src") },
});
copyFileSync("package.json", resolve(dist, "package.json"));
