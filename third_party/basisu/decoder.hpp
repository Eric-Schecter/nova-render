#pragma once

#if defined(__GNUC__) || defined(__clang__)
#pragma GCC system_header
#endif

// Build only the targets in KTX2.hpp. Do not leak Basis or Zstd symbols into
// applications that also link those libraries.
#define BASISD_SUPPORT_DXT1 0
#define BASISD_SUPPORT_DXT5A 0
#define BASISD_SUPPORT_BC7 1
#define BASISD_SUPPORT_PVRTC1 0
#define BASISD_SUPPORT_PVRTC2 0
#define BASISD_SUPPORT_ETC2_EAC_A8 1
#define BASISD_SUPPORT_ETC2_EAC_RG11 0
#define BASISD_SUPPORT_ASTC 1
#define BASISD_SUPPORT_ASTC_HIGHER_OPAQUE_QUALITY 0
#define BASISD_SUPPORT_ATC 0
#define BASISD_SUPPORT_FXT1 0
#define BASISD_SUPPORT_UASTC_HDR 0
#define basisu nova_basisu
#define basist nova_basist
#define astc_helpers nova_astc_helpers
#include "transcoder/basisu_transcoder.h"

namespace
{
#include "zstd/zstddeclib.c"
}
#include "transcoder/basisu_transcoder.cpp"

#undef astc_helpers
#undef basist
#undef basisu
