import { buildSync } from "esbuild";

buildSync({
  entryPoints: ["src/background.js"],
  bundle: true,
  format: "iife",
  target: "es2020",
  minify: false,
  outfile: "dist/background.js",
});