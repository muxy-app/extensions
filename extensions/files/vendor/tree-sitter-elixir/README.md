# tree-sitter-elixir (vendored)

`tree-sitter-elixir.wasm` and `highlights.scm` (from `queries/highlights.scm`)
are copied unmodified from the
[`tree-sitter-elixir`](https://github.com/elixir-lang/tree-sitter-elixir) npm
package, version 0.3.5, under the Apache 2.0 license in `LICENSE`.

They are vendored instead of installed because the npm package declares a
required peer dependency on the native `tree-sitter@^0.21`, which conflicts with
the `tree-sitter@^0.22` peer of `@tree-sitter-grammars/tree-sitter-lua`. The
editor only needs the WASM grammar and the highlight query.

To update, take both files from a newer release of the package and change the
version above.
