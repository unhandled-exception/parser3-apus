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

extern "C" int CORD_cmp(CORD a, CORD b);

extern "C" int CORD_cmp(CORD a, CORD b) {
	const char *sa=(const char *)a;
	const char *sb=(const char *)b;
	if(!sa)
		sa="";
	if(!sb)
		sb="";
	return strcmp(sa, sb);
}

HashCode String::Body::get_hash_code() const {
	const char *text=(const char *)get_cord();
	uint code=0;
	if(text && *text)
		generic_hash_code(code, text);
	return code ? (HashCode)code : 1;
}

static bool check(bool ok) {
	return ok;
}

int main() {
	Hash<int, void *> hash;
	if(check(hash.put(1, (void *)1)) || hash.get(1)!=(void *)1)
		return 1;
	if(!hash.remove(1) || hash.contains(1))
		return 2;

	HashString<void *> strings;
	if(check(strings.put(String::Body("key"), (void *)1))
		|| strings.get("key")!=(void *)1)
		return 3;
	if(check(strings.put(String::Body("other"), (void *)2)))
		return 4;
	strings.rename(String::Body("key"), String::Body("renamed"));
	if(strings.get("key") || strings.get("renamed")!=(void *)1)
		return 5;
	strings.remove(String::Body("other"));
	if(strings.contains(String::Body("other")) || strings.count()!=1)
		return 6;
	strings.clear();
	if(strings.count()!=0 || strings.contains(String::Body("renamed")))
		return 7;
	return 0;
}
EOF

# HASH_ORDER disabled.
awk '$0 != "#define HASH_ORDER"' parser3/src/include/pa_common.h > "$case_dir/order/pa_common.h"
assert_exit 0 "$CXX" -std=c++17 -Wall -Wextra -Werror \
	-DHAVE_CONFIG_H -Iunit/config -I"$case_dir/order" -Iparser3/src/include \
	-DPA_DEBUG_DISABLE_GC -o "$case_dir/probe-order" "$case_dir/probe.C"
assert_exit 0 "$case_dir/probe-order"

# HASH_CODE_CACHING disabled: keep pa_common/pa_hash/pa_string copies together.
awk '$0 != "#define HASH_CODE_CACHING"' parser3/src/include/pa_string.h > "$case_dir/cache/pa_string.h"
cp parser3/src/include/pa_common.h parser3/src/include/pa_hash.h "$case_dir/cache/"
assert_exit 0 "$CXX" -std=c++17 -Wall -Wextra -Werror \
	-DHAVE_CONFIG_H -Iunit/config -I"$case_dir/cache" -Iparser3/src/include \
	-DPA_DEBUG_DISABLE_GC -o "$case_dir/probe-cache" "$case_dir/probe.C"
assert_exit 0 "$case_dir/probe-cache"

finish hash-configs
