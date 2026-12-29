# Basis Universal 1.60 WebAssembly transcoder

Files originate from [BinomialLLC/basis_universal v1_60, webgl/transcoder/build](https://github.com/BinomialLLC/basis_universal/tree/v1_60/webgl/transcoder/build).
The source archive hash is recorded in `third_party/basisu/README.md` in
the Nova source tree. The binary is unchanged. Nova replaces the wrapper's
CommonJS loader and export with a caller-provided WASM buffer and ESM export,
and normalizes whitespace. SHA-256 of the original upstream files:

```text
867e354b478d62f029bda7437f522f9fffa07b34ba71ac2c858c6742a436bb63  basis_transcoder.wasm
36a1528ad2a9a94d3b43ed63e9fe4bcff8e6ecb6e02534dbc907624551c7846c  basis_transcoder.js
```

* Basis Universal, copyright 2019–2024 Binomial LLC and 2016 The Android
  Open Source Project. [Apache License 2.0](LICENSE).
* Zstandard, copyright 2016–present Facebook, Inc. [BSD 3-Clause](LICENSE-zstd).

The full Web SDK reads the adjacent WASM file on first use of KTX2.
When serving the source modules directly, keep this directory intact.
