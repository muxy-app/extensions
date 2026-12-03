import { cpSync, existsSync, mkdirSync, rmSync } from "node:fs";

const out = "dist";
rmSync(out, { recursive: true, force: true });
mkdirSync(out);

cpSync("src", out, { recursive: true });
cpSync("assets/icon.svg", `${out}/icon.svg`);
if (existsSync("screenshots")) cpSync("screenshots", `${out}/screenshots`, { recursive: true });
cpSync("package.json", `${out}/package.json`);
