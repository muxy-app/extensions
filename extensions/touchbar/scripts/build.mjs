// Copies the extension into dist/, which is what the store publishes.
// While developing, load the folder itself and skip this: Muxy loads dist/
// instead of the folder whenever dist/ exists.
import { cpSync, rmSync, mkdirSync } from "node:fs";

rmSync("dist", { recursive: true, force: true });
mkdirSync("dist");
for (const path of ["package.json", "background.js", "icon.svg", "helper", "screenshots", "README.md"]) {
  cpSync(path, `dist/${path}`, { recursive: true });
}
console.log("built dist/");
