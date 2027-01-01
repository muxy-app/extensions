import { defineConfig } from "vite";
import { resolve } from "node:path";

export default defineConfig({
  base: "./",
  resolve: {
    alias: { "@": resolve(__dirname, "src") },
  },
  build: {
    outDir: "dist",
    emptyOutDir: true,
    minify: false,
    rollupOptions: {
      input: {
        pet: resolve(__dirname, "pet/index.html"),
        picker: resolve(__dirname, "picker/index.html"),
      },
    },
  },
});