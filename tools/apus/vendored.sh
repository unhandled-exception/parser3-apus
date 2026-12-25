#!/bin/sh
# Build helpers for vendored OpenSSL and gost-engine (sourced, not executed).
#
# Callers provide ROOT, LIB_SRC, LIB, BUILD, jobs and die() before sourcing.
# The tracked archives in lib_src/ are never patched; the provider sources are
# assembled from lib_src/ archives into a disposable build directory.
#
# The OpenSSL flag set is the compact profile confirmed by the T8b spike
# (docs/adr/0021-vendored-openssl-gost.md): EC family, threads/thread-pool,
# secure-memory, DSO/module, Argon2 and BLAKE2 stay enabled; TLS/service
# features and optional algorithms are disabled. no-deprecated breaks
# gost-engine v3.0.5 (EC_KEY is gone), so deprecated stays enabled. no-engine
# and no-legacy are compatible with the provider-only gost build.
APUS_OPENSSL_FLAGS=$(cat "$ROOT/tools/apus/openssl-flags.txt")

# libprov v3.0.5 submodule commit (provider-corner/libprov).
APUS_LIBPROV_COMMIT=d5d381f71c90fe0c91f861784b715b189554f1f2
APUS_LIBPROV_ARCHIVE=libprov-d5d381f.tar.gz

vendored_openssl_target() {
	case "$(uname -s 2>/dev/null || echo unknown)" in
		MINGW*|MSYS*|CYGWIN*)
			case "$(uname -m 2>/dev/null || echo unknown)" in
				i686|i386) printf '%s' mingw ;;
				*) printf '%s' mingw64 ;;
			esac
			;;
		*) printf '' ;;
	esac
}

vendored_openssl_prefix() {
	printf '%s' "$LIB/openssl"
}

vendored_gost_prefix() {
	printf '%s' "$LIB/gost"
}

vendored_openssl_artifact() {
	for candidate in \
		"$1/lib/libcrypto.so.3" \
		"$1/lib/libcrypto.3.dylib" \
		"$1/lib/libcrypto.dll.a" \
		"$1/lib/libcrypto.a"; do
		if [ -f "$candidate" ]; then
			printf '%s' "$candidate"
			return 0
		fi
	done
	return 1
}

vendored_gost_artifact() {
	for candidate in \
		"$1/gostprov.so" \
		"$1/gostprov.dylib" \
		"$1/gostprov.dll"; do
		if [ -f "$candidate" ]; then
			printf '%s' "$candidate"
			return 0
		fi
	done
	return 1
}

vendored_stamp_matches() {
	[ -f "$1/.apus-version" ] && [ "$(tr -d '\r\n' < "$1/.apus-version")" = "$2" ]
}

vendored_sha256_file() {
	if command -v sha256sum >/dev/null 2>&1; then
		sha256sum "$1" | awk '{print $1}'
	elif command -v shasum >/dev/null 2>&1; then
		shasum -a 256 "$1" | awk '{print $1}'
	elif command -v perl >/dev/null 2>&1; then
		perl -MDigest::SHA=sha256_hex -e '
			open my $fh, "<", $ARGV[0] or die "cannot open $ARGV[0]: $!";
			binmode $fh;
			local $/;
			print sha256_hex(<$fh>), "\n";
		' "$1"
	else
		die "no SHA-256 tool found (need sha256sum, shasum or perl)"
	fi
}

vendored_verify_archive() {
	_name=$1
	[ -f "$LIB_SRC/SHA256SUMS" ] || die "missing $LIB_SRC/SHA256SUMS"
	[ -f "$LIB_SRC/$_name" ] || die "missing $LIB_SRC/$_name"
	_expected=$(awk -v n="$_name" '$2 == n { print $1; exit }' "$LIB_SRC/SHA256SUMS")
	[ -n "$_expected" ] || die "no checksum for $_name in $LIB_SRC/SHA256SUMS"
	_actual=$(vendored_sha256_file "$LIB_SRC/$_name")
	[ "$_actual" = "$_expected" ] || die "checksum mismatch for $_name"
}

vendored_build_openssl() (
	set -eu
	version=$(apus_openssl_version) || exit 1
	prefix=$(vendored_openssl_prefix)
	stamp_value="$version $APUS_OPENSSL_FLAGS"
	if vendored_stamp_matches "$prefix" "$stamp_value" &&
		[ -f "$prefix/include/openssl/evp.h" ] &&
		vendored_openssl_artifact "$prefix" >/dev/null; then
		return 0
	fi
	vendored_verify_archive "openssl-$version.tar.gz"

	src_dir="openssl-$version"
	work="$BUILD/vendor"
	rm -rf "$prefix" "$work/$src_dir"
	mkdir -p "$work"
	echo "--- unpacking openssl-$version.tar.gz ---"
	tar -xzf "$LIB_SRC/openssl-$version.tar.gz" -C "$work"
	[ -d "$work/$src_dir" ] || die "openssl-$version.tar.gz did not contain $src_dir/"

	(
		cd "$work/$src_dir"
		target=$(vendored_openssl_target)
		echo "--- configuring openssl-$version ---"
		if [ -n "$target" ]; then
			./Configure $target $APUS_OPENSSL_FLAGS \
				--prefix="$prefix" --libdir=lib
		else
			./Configure $APUS_OPENSSL_FLAGS \
				--prefix="$prefix" --libdir=lib
		fi
		echo "--- building openssl-$version ---"
		make -j"$jobs" build_libs
		make install_dev
	)

	if [ "$(uname -s 2>/dev/null || echo unknown)" = Darwin ]; then
		# Make the shipped dylib relocatable: users run bin/parser3 with
		# libcrypto in bin/lib and RPATH @loader_path/lib.
		for dylib in "$prefix"/lib/libcrypto.[0-9]*.dylib; do
			[ -f "$dylib" ] || continue
			install_name_tool -id "@rpath/${dylib##*/}" "$dylib"
		done
	fi

	printf '%s\n' "$stamp_value" > "$prefix/.apus-version"
	rm -rf "$work/$src_dir"
)

vendored_build_gost() (
	set -eu
	version=$(apus_gost_engine_version) || exit 1
	prefix=$(vendored_gost_prefix)
	stamp_value="$version $APUS_LIBPROV_COMMIT $APUS_OPENSSL_FLAGS"
	if vendored_stamp_matches "$prefix" "$stamp_value" &&
		vendored_gost_artifact "$prefix" >/dev/null; then
		return 0
	fi
	vendored_verify_archive "gost-engine-$version.tar.gz"
	vendored_verify_archive "$APUS_LIBPROV_ARCHIVE"

	src_dir="engine-$version"
	libprov_dir="libprov-${APUS_LIBPROV_COMMIT}"
	work="$BUILD/vendor"
	build="$BUILD/gost-engine-$version"
	rm -rf "$prefix" "$work/$src_dir" "$work/$libprov_dir" "$build"
	mkdir -p "$work"

	echo "--- unpacking gost-engine-$version.tar.gz and $APUS_LIBPROV_ARCHIVE ---"
	tar -xzf "$LIB_SRC/gost-engine-$version.tar.gz" -C "$work"
	tar -xzf "$LIB_SRC/$APUS_LIBPROV_ARCHIVE" -C "$work"
	[ -d "$work/$src_dir" ] || die "gost-engine-$version.tar.gz did not contain $src_dir/"
	[ -d "$work/$libprov_dir" ] || die "$APUS_LIBPROV_ARCHIVE did not contain $libprov_dir/"
	rm -rf "$work/$src_dir/libprov"
	mv "$work/$libprov_dir" "$work/$src_dir/libprov"

	module_link_flags=
	case "$(uname -s 2>/dev/null || echo unknown)" in
		Darwin) module_link_flags="-Wl,-rpath,@loader_path" ;;
		*)
			if [ -z "$(vendored_openssl_target)" ]; then
				module_link_flags='-Wl,-rpath,$ORIGIN'
			fi
			;;
	esac

	echo "--- configuring gost-engine-$version ---"
	cmake -S "$work/$src_dir" -B "$build" \
		-DCMAKE_BUILD_TYPE=Release \
		-DCMAKE_INSTALL_PREFIX="$prefix" \
		-DCMAKE_INSTALL_LIBDIR=lib \
		-DOPENSSL_ROOT_DIR="$(vendored_openssl_prefix)" \
		-DOPENSSL_ENGINES_DIR="$prefix/lib/engines" \
		-DGOST_BUILD_ENGINE=OFF \
		-DGOST_BUILD_PROVIDER=ON \
		-DCMAKE_SKIP_RPATH=ON \
		${module_link_flags:+-DCMAKE_MODULE_LINKER_FLAGS=$module_link_flags} ||
		die "cmake configure failed for gost-engine-$version"
	echo "--- building gost-engine-$version (gost_prov) ---"
	cmake --build "$build" --target gost_prov --parallel "$jobs" ||
		die "cmake build failed for gost-engine-$version"

	artifact=
	for candidate in "$build"/bin/gostprov.so "$build"/bin/gostprov.dylib \
		"$build"/bin/gostprov.dll "$build"/bin/*/gostprov.dll; do
		if [ -f "$candidate" ]; then
			artifact=$candidate
			break
		fi
	done
	[ -n "$artifact" ] || die "gost-engine-$version did not build gostprov"
	mkdir -p "$prefix"
	cp "$artifact" "$prefix/${artifact##*/}"
	printf '%s\n' "$stamp_value" > "$prefix/.apus-version"
	rm -rf "$work/$src_dir" "$build"
)
