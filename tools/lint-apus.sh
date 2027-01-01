#!/bin/sh
# Static analysis for Apus C++ only.
#
# Upstream parser3 sources are deliberately
# out of scope. The lists below cover what this script can lint without a
# compile DB; the Parser class adapter additionally runs in the Docker build
# with LINT_APUS=1. Add an upstream file here only with an explicit decision
# to own its lint status.
set -eu

ROOT=$(CDPATH= cd -- "$(dirname "$0")/.." && pwd)
cd "$ROOT"

CPPCHECK=${CPPCHECK:-cppcheck}
CLANG_TIDY=${CLANG_TIDY:-clang-tidy}

. "$ROOT/tools/apus/version.sh"
OPENSSL_VERSION=$(apus_openssl_version) || exit 1
GOST_ENGINE_VERSION=$(apus_gost_engine_version) || exit 1
VERSION_DEFINES="-DAPUS_OPENSSL_VERSION=$OPENSSL_VERSION -DAPUS_GOST_ENGINE_VERSION=$GOST_ENGINE_VERSION"
OPENSSL_DIR="$ROOT/lib/openssl"
sh "$ROOT/tools/apus/build-openssl.sh"
OPENSSL_INCLUDES="-I$OPENSSL_DIR/include"
OPENSSL_LINT=0
if printf '#include <openssl/core_names.h>\n#include <openssl/err.h>\n#include <openssl/evp.h>\n#include <openssl/kdf.h>\n#include <openssl/params.h>\n#include <openssl/opensslv.h>\n#if OPENSSL_VERSION_NUMBER < 0x30000000L\n#error OpenSSL 3.0 required\n#endif\n' | ${CC:-cc} -E -x c - $OPENSSL_INCLUDES >/dev/null 2>&1; then
	OPENSSL_LINT=1
fi
CORE_INCLUDES="-Iparser3/src/lib/pa_apus_crypto -Iparser3/src/classes"
# md5 is C-only: needed to resolve pa_sha2.h in test_sha2.c and must not leak
# into TIDY_INCLUDES.
CPPCHECK_C_INCLUDES="$CORE_INCLUDES -Iparser3/src/lib/md5"
# clang-tidy parses upstream headers (pa_os.h, pa_string.h) for the timer test,
# so it needs src/include plus the OpenSSL headers; cppcheck must not
# get them: without the include path its missingInclude noise stays suppressed
# and upstream/OpenSSL headers are not analysed.
TIDY_INCLUDES="$CORE_INCLUDES $OPENSSL_INCLUDES -Iparser3/src/include"
# types/ is absent on purpose, same reason as src/include: with -Iparser3/src/types
# cppcheck parses upstream type headers (pa_junction.h, pa_vhash.h,
# pa_vmethod_frame.h) and fails on their warnings. The fork's own type headers,
# pa_vapus_crypto.h and pa_vapus_legacy.h, are analysed by clang-tidy in the
# Docker build (LINT_APUS=1), which has the generated Parser3 headers.

# cppcheck needs one standard per language: C++ (adapter, core, C++ tests)
# and C (SHA-2 test) are checked separately.
APUS_CLASS_SOURCES="parser3/src/classes/apus_crypto.C
parser3/src/classes/apus_legacy.C"
CORE_LIB_SOURCES="parser3/src/lib/pa_apus_crypto/pa_apus_crypto.C
parser3/src/lib/pa_apus_crypto/pa_apus_crypto_openssl.C"
TEST_SOURCES="unit/test_apus_crypto.C
unit/test_vectors.C
unit/test_legacy.C
unit/test_framework.C
unit/test_apus_crypto_policy.C
unit/test_argon2.C
unit/test_wipe.C
unit/test_gost.C
unit/test_digest_wipe.C
unit/test_version.C
unit/test_version_lto.C
unit/bench_apus_crypto.C
unit/test_timer.C
unit/test_apus_string_core.C"
STRING_CORE_LINT_SOURCES="unit/test_apus_string_core.C
unit/string_core_support.C
unit/string_core_alloc.C"
CPPCHECK_FILES="$APUS_CLASS_SOURCES
$CORE_LIB_SOURCES
$TEST_SOURCES"
CPPCHECK_C_FILES="unit/test_sha2.c"
# Автономный тест строкового ядра включает настоящие заголовки Parser3 и
# unit-конфиг (GC off, стаб pcre2.h), поэтому проверяется отдельно от crypto-тестов.
STRING_CORE_CPPCHECK_INCLUDES="-Iparser3/src/main -Iparser3/src/types -Iparser3/src/classes -Iparser3/src/sql -Iparser3/src/lib/punycode -Iparser3/src/lib/cord/include -Iparser3/src/include"
STRING_CORE_DEFINES="-DHAVE_CONFIG_H -Iunit/config -DPA_DEBUG_DISABLE_GC"

# clang-tidy needs a full compile command; the Parser class adapter needs the
# generated Parser3 headers, so it is linted inside the Docker build with
# LINT_APUS=1 (see docker/run-in-container.sh) rather than here.
TIDY_FILES="$CORE_LIB_SOURCES
$TEST_SOURCES"
if [ "$OPENSSL_LINT" != 1 ]; then
	echo "lint: vendored OpenSSL headers not found in $OPENSSL_DIR/include" >&2
	exit 1
fi

echo "--- apus crypto source rules ---"
# Apus crypto code must take randomness and cleansing from OpenSSL, not from
# upstream pa_random; keep those names out of the fork-owned sources.
if grep -nE '#include[[:space:]]*"pa_random\.h"' \
	$APUS_CLASS_SOURCES parser3/src/classes/apus_*.h \
	$CORE_LIB_SOURCES \
	parser3/src/lib/pa_apus_crypto/pa_apus_crypto.h \
	parser3/src/lib/pa_apus_crypto/pa_apus_crypto_openssl.h; then
	echo "lint: apus crypto code must use OpenSSL, not pa_random" >&2
	exit 1
fi

echo "--- cppcheck ---"
for file in $CPPCHECK_FILES $CPPCHECK_C_FILES; do
	echo "  $file"
done
CPPCHECK_FILES_STANDALONE=$(printf '%s\n' "$CPPCHECK_FILES" | grep -Ev '^unit/(test_version(_lto)?|test_apus_string_core)\.C$')
# Intentional word splitting: paths and flags are plain words.
$CPPCHECK --quiet --language=c++ --std=c++17 \
	--enable=warning,performance,portability \
	--suppress=missingIncludeSystem \
	--inline-suppr \
	--error-exitcode=1 \
	$CORE_INCLUDES $VERSION_DEFINES \
	$CPPCHECK_FILES_STANDALONE
# test_version.C and its LTO variant include pa_version.h; give cppcheck only
# src/include for them, keeping upstream headers out of the other files.
$CPPCHECK --quiet --language=c++ --std=c++17 \
	--enable=warning,performance,portability \
	--suppress=missingIncludeSystem \
	--inline-suppr \
	--error-exitcode=1 \
	$CORE_INCLUDES -Iparser3/src/include $VERSION_DEFINES \
	unit/test_version.C unit/test_version_lto.C
if [ -n "$CPPCHECK_C_FILES" ]; then
	# test_sha2.c is C: clang-tidy runs on C++ files only (T83), so the C test
	# is covered by cppcheck alone.
	$CPPCHECK --quiet --language=c --std=c99 \
		--enable=warning,performance,portability \
		--suppress=missingIncludeSystem \
		--inline-suppr \
		--error-exitcode=1 \
		$CPPCHECK_C_INCLUDES \
		$CPPCHECK_C_FILES
fi
# Заголовки upstream Parser3 включаются только для типов; их прежние
# предупреждения не входят в lint-статус форка, как и у crypto-цели.
$CPPCHECK --quiet --language=c++ --std=c++17 \
	--enable=warning,performance,portability \
	--suppress=missingIncludeSystem \
	--suppress='*:*parser3/*' \
	--inline-suppr \
	--error-exitcode=1 \
	$STRING_CORE_DEFINES $STRING_CORE_CPPCHECK_INCLUDES \
	$STRING_CORE_LINT_SOURCES

echo "--- clang-tidy ---"
TIDY_FILES_NO_STRING_CORE=$(printf '%s\n' "$TIDY_FILES" | grep -Ev '^unit/test_apus_string_core\.C$')
for file in $TIDY_FILES_NO_STRING_CORE; do
	echo "  $file"
	$CLANG_TIDY --quiet --warnings-as-errors='*' "$file" -- -std=c++17 $TIDY_INCLUDES $VERSION_DEFINES
done
echo "--- clang-tidy (string core) ---"
for file in $STRING_CORE_LINT_SOURCES; do
	echo "  $file"
	$CLANG_TIDY --quiet --header-filter='^unit/' --warnings-as-errors='*' "$file" -- -std=c++17 $STRING_CORE_DEFINES $STRING_CORE_CPPCHECK_INCLUDES
done

echo "lint: OK"
