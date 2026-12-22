import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createHighlighter, createJavaScriptRegexEngine as createDefaultEngine } from "shiki";
import { createJavaScriptRegexEngine } from "@/diff/regex-engine";
import { lazyProbe } from "../scripts/lazy-regex-probe.mjs";

const flagsOf = (scanner) => scanner.regexps.map((regex) => regex?.flags ?? "");

test("regexes avoid the v flag unless a pattern needs it", () => {
  const engine = createJavaScriptRegexEngine();
  assert.ok(!flagsOf(engine.createScanner(["[^a-z\\s]+"]))[0].includes("v"));
  assert.ok(flagsOf(engine.createScanner(["[a-z&&[^b]]"]))[0].includes("v"));
});

test("tokens match the default engine", async () => {
  const code = readFileSync(new URL("../src/diff/app.js", import.meta.url), "utf8");
  const tokens = await Promise.all(
    [createDefaultEngine(), createJavaScriptRegexEngine()].map(async (engine) => {
      const highlighter = await createHighlighter({ themes: ["vitesse-dark"], langs: ["typescript"], engine });
      return highlighter.codeToTokensBase(code, { lang: "typescript", theme: "vitesse-dark" });
    }),
  );
  assert.deepEqual(tokens[1], tokens[0]);
});

test("the WebKit probe in oniguruma-to-es becomes lazy and keeps its value", async () => {
  const source = readFileSync(new URL("../node_modules/oniguruma-to-es/dist/esm/index.js", import.meta.url), "utf8");
  assert.ok(lazyProbe(source));
  const patched = lazyProbe('const flags = {}; let runs = 0; const probe = () => (runs += 1) > 0;\nflags.bugNestedClassIgnoresNegation = probe();');
  const module = await import(`data:text/javascript,${encodeURIComponent(`${patched}\nexport { flags, runs };`)}`);
  assert.equal(module.runs, 0);
  assert.equal(module.flags.bugNestedClassIgnoresNegation, true);
  assert.equal(module.flags.bugNestedClassIgnoresNegation && module.runs, 1);
  assert.equal(lazyProbe("const nothing = 1;"), null);
});
