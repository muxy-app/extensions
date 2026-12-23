# tree-sitter-blood

The [Blood](https://github.com/anomalyco/blood) grammar isn't on npm, so its
WebAssembly build and highlight query are kept here. MIT licensed, see `LICENSE`.

- **Source:** [`anomalyco/tree-sitter-blood`](https://github.com/anomalyco/tree-sitter-blood)
  at `53868306130cb4039580b2d12bf9d57684f93ab8` (0.1.0)
- **Built with:** tree-sitter CLI 0.26.13 (wasi-sdk 29)
- **SHA-256 of the wasm:** `83b4f6479a3d728cc758f7a29b18bf5958cd3cd0fd309d6be3bc622d2bac6ed9`

To update, check out the new commit, copy `queries/highlights.scm` and
`LICENSE` here, update this file, and build:

```bash
tree-sitter build --wasm -o tree-sitter-blood.wasm <path to the checkout>
```
