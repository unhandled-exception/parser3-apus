#!/bin/sh
. "$(dirname "$0")/lib.sh"

cd "$ROOT"
CXX=${CXX:-c++}

case_dir="$TMP_ROOT/hash-configs"
mkdir -p "$case_dir/order" "$case_dir/cache"

# Minimal translation unit using both hash table variants from pa_common.h.
cat > "$case_dir/probe.C" <<'EOF'
#include <climits>
#include <cstdlib>

#include "pa_common.h"

static const uint64_t probe_key[2]={1, 2};

const uint64_t *pa_hash_key() {
	return probe_key;
}

void *pa_fail_alloc(const char *, size_t) {
	std::abort();
}

int main() {
	Hash<int, void *> hash;
	hash.put(1, (void *)1);
	hash.remove(1);
	HashString<void *> strings;
	strings.put(String::Body("key"), (void *)1);
	strings.get("key");
	strings.remove(String::Body("key"));
	strings.rename(String::Body("from"), String::Body("to"));
	return 0;
}
EOF

# HASH_ORDER disabled.
awk '$0 != "#define HASH_ORDER"' parser3/src/include/pa_common.h > "$case_dir/order/pa_common.h"
assert_exit 0 "$CXX" -std=c++17 -Wall -Wextra -Werror \
	-DHAVE_CONFIG_H -Iunit/config -I"$case_dir/order" -Iparser3/src/include \
	-DPA_DEBUG_DISABLE_GC -fsyntax-only "$case_dir/probe.C"

# HASH_CODE_CACHING disabled: keep pa_common/pa_hash/pa_string copies together.
awk '$0 != "#define HASH_CODE_CACHING"' parser3/src/include/pa_string.h > "$case_dir/cache/pa_string.h"
cp parser3/src/include/pa_common.h parser3/src/include/pa_hash.h "$case_dir/cache/"
assert_exit 0 "$CXX" -std=c++17 -Wall -Wextra -Werror \
	-DHAVE_CONFIG_H -Iunit/config -I"$case_dir/cache" -Iparser3/src/include \
	-DPA_DEBUG_DISABLE_GC -fsyntax-only "$case_dir/probe.C"

finish hash-configs
