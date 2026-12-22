const MODULE = "/oniguruma-to-es/dist/esm/index.js";
const PROBE = /(\w+)\.bugNestedClassIgnoresNegation\s*=\s*([^;]+);/;

export function lazyProbe(code) {
  if (!PROBE.test(code)) return null;
  return code.replace(
    PROBE,
    (_, flags, probe) => `{ let known; Object.defineProperty(${flags}, "bugNestedClassIgnoresNegation", { get: () => (known ??= ${probe}) }); }`,
  );
}

export function lazyRegexProbe() {
  return {
    name: "lazy-regex-probe",
    transform(code, id) {
      if (!id.endsWith(MODULE)) return null;
      const patched = lazyProbe(code);
      if (!patched) this.error(`${id} no longer has the WebKit regex probe; update or remove scripts/lazy-regex-probe.mjs`);
      return { code: patched, map: null };
    },
  };
}
