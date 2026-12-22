import { createJavaScriptRegexEngine as createEngine, defaultJavaScriptRegexConstructor as compile } from "@shikijs/engine-javascript";

function regexConstructor(pattern) {
  try {
    return compile(pattern, { target: "ES2018" });
  } catch {
    return compile(pattern, { target: "auto" });
  }
}

export const createJavaScriptRegexEngine = () => createEngine({ regexConstructor });
