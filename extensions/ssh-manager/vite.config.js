export default {
  root: "src",
  publicDir: "../public",
  build: {
    outDir: "../dist",
    emptyOutDir: true,
    rollupOptions: { input: { panel: "src/panel/index.html" } }
  }
};
