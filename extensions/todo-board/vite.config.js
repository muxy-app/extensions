import { resolve } from "node:path";
import { defineConfig } from "vite";

export default defineConfig({
  base: "./",
  resolve: {
    alias: { "@muxy/ui": resolve(__dirname, "../../shared/ui") },
  },
  build: {
    outDir: "dist",
    emptyOutDir: true,
    rollupOptions: {
      input: { board: resolve(__dirname, "panel/index.html") },
    },
  },
});
