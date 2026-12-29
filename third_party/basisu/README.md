# Basis Universal 1.60

Nova's optional glTF loader uses the CPU transcoder from
[BinomialLLC/basis_universal at v1_60](https://github.com/BinomialLLC/basis_universal/tree/v1_60).
The same release supplies the WebAssembly module in `web/src/basis`. Source
archive SHA-512, verified against the vcpkg basisu port:

```text
9464a944b2eaad5574e5f54b5d528be29d498f53463db1e00791ed61f0c497d4f1b9f8f78dba0e99c979ce70a894f8786b5ebef4b7741bfd244c7b56b7fb04fe
```

* `transcoder/` includes the upstream decoder, headers and only the conversion
  tables needed by `decoder.hpp`. Copyright 2019–2024 Binomial LLC and
  2016 The Android Open Source Project. Apache 2.0, see [LICENSE](LICENSE).
  In `basisu_containers.h`, the two 64-bit literal calls to `safe_shift_left`
  use an explicit `uint64_t` to avoid ambiguous overloads on LP64 targets.
* `zstd/` contains the bundled Zstandard decompressor and header. Copyright
  2016–present Facebook, Inc. BSD 3-Clause, see [zstd/LICENSE](zstd/LICENSE).
  The amalgamation uses C++ linkage so we can keep the symbols private to
  this translation unit. No other application copy of Zstd is required.
* `decoder.hpp` is Nova's private integration header. It selects LDR targets,
  mirrors the upstream WebAssembly ASTC table choice and namespaces the
  decoder symbols. Compile only `render/src/BasisDecoder.cpp`, with strict
  aliasing disabled for GCC and Clang. Vendor whitespace is normalized.
