import { existsSync } from "node:fs";
import { registerHooks } from "node:module";

const SRC = new URL("../../src/", import.meta.url);

registerHooks({
  resolve(specifier, context, next) {
    if (specifier.startsWith("@/")) {
      const path = specifier.slice(2);
      const file = [path, `${path}.js`, `${path}/index.js`].find((name) => name.endsWith(".js") && existsSync(new URL(name, SRC)));
      return next(new URL(file ?? path, SRC).href, context);
    }
    return next(specifier, context);
  },
});
