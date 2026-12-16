#!/bin/sh
# Static analysis for Apus C++ only.
#
# Upstream parser3 sources and the vendored argon2 library are deliberately
# out of scope. The lists below cover what this script can lint without a
# compile DB; the Parser class adapter additionally runs in the Docker build
# with LINT_APUS=1. Add an upstream file here only with an explicit decision
# to own its lint status.
set -eu

ROOT=$(CDPATH= cd -- "$(dirname "$0")/.." && pwd)
cd "$ROOT"

CPPCHECK=${CPPCHECK:-cppcheck}
CLANG_TIDY=${CLANG_TIDY:-clang-tidy}

OPENSSL_INCLUDES=
OPENSSL_LINT=0
if command -v pkg-config >/dev/null 2>&1; then
	OPENSSL_INCLUDES=$(pkg-config --cflags openssl 2>/dev/null || true)
fi
if printf '#include <openssl/core_names.h>\n#include <openssl/err.h>\n#include <openssl/evp.h>\n#include <openssl/kdf.h>\n#include <openssl/params.h>\n#include <openssl/opensslv.h>\n#if OPENSSL_VERSION_NUMBER < 0x30000000L\n#error OpenSSL 3.0 required\n#endif\n' | ${CC:-cc} -E -x c - $OPENSSL_INCLUDES >/dev/null 2>&1; then
	OPENSSL_LINT=1
fi
CORE_INCLUDES="-Iparser3/src/lib/pa_apus_crypto -Iparser3/src/lib/argon2 -Iparser3/src/classes"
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
CPPCHECK_FILES="parser3/src/classes/apus_crypto.C
parser3/src/classes/apus_legacy.C
parser3/src/lib/pa_apus_crypto/pa_apus_crypto.C
parser3/src/lib/pa_apus_crypto/pa_apus_crypto_openssl.C
unit/test_apus_crypto.C
unit/test_vectors.C
unit/test_legacy.C
unit/test_framework.C
unit/test_apus_crypto_policy.C
unit/test_argon2.C
unit/test_wipe.C
unit/test_version.C
unit/bench_apus_crypto.C
unit/test_timer.C"
CPPCHECK_C_FILES="unit/test_sha2.c"

# clang-tidy needs a full compile command; the Parser class adapter needs the
# generated Parser3 headers, so it is linted inside the Docker build with
# LINT_APUS=1 (see docker/run-in-container.sh) rather than here.
TIDY_FILES="parser3/src/lib/pa_apus_crypto/pa_apus_crypto.C
parser3/src/lib/pa_apus_crypto/pa_apus_crypto_openssl.C
unit/test_apus_crypto.C
unit/test_vectors.C
unit/test_legacy.C
unit/test_framework.C
unit/test_apus_crypto_policy.C
unit/test_argon2.C
unit/test_wipe.C
unit/test_version.C
unit/bench_apus_crypto.C
unit/test_timer.C"
if [ "$OPENSSL_LINT" != 1 ]; then
	echo "lint: OpenSSL >= 3.0 headers not found" >&2
	exit 1
fi

echo "--- apus crypto source rules ---"
# Apus crypto code must take randomness and cleansing from OpenSSL, not from
# upstream pa_random; keep the two patterns out of the fork-owned sources.
if grep -nE '#include[[:space:]]*"pa_random\.h"|random_secure[[:space:]]*\(' \
	parser3/src/classes/apus_*.C parser3/src/classes/apus_*.h \
	parser3/src/lib/pa_apus_crypto/pa_apus_crypto.h \
	parser3/src/lib/pa_apus_crypto/pa_apus_crypto.C \
	parser3/src/lib/pa_apus_crypto/pa_apus_crypto_openssl.h \
	parser3/src/lib/pa_apus_crypto/pa_apus_crypto_openssl.C; then
	echo "lint: apus crypto code must use OpenSSL, not pa_random/random_secure" >&2
	exit 1
fi

echo "--- cppcheck ---"
for file in $CPPCHECK_FILES $CPPCHECK_C_FILES; do
	echo "  $file"
done
# Intentional word splitting: paths and flags are plain words.
$CPPCHECK --quiet --language=c++ --std=c++03 \
	--enable=warning,performance,portability \
	--suppress=missingIncludeSystem \
	--inline-suppr \
	--error-exitcode=1 \
	$CORE_INCLUDES \
	$CPPCHECK_FILES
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

echo "--- clang-tidy ---"
for file in $TIDY_FILES; do
	echo "  $file"
	$CLANG_TIDY --quiet "$file" -- -std=c++03 $TIDY_INCLUDES
done

echo "lint: OK"
