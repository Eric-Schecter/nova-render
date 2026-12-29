# meshoptimizer 1.0

The codec sources, header and MIT license are from
[zeux/meshoptimizer v1.0](https://github.com/zeux/meshoptimizer/tree/v1.0).
SHA-256 of the GitHub tag archive is
`30d1c3651986b2074e847b17223a7269c9612ab7f148b944250f81214fed4993`.

Only `src/{indexcodec.cpp,vertexcodec.cpp,vertexfilter.cpp,meshoptimizer.h}` are
vendored. The three codec files are unmodified. The private header disables
C++ wrappers and prefixes the codec symbols and namespace so hosts can also
link their own meshoptimizer (e.g. for encoding). Keep this header private.
