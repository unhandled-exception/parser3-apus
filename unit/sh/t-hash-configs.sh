#!/bin/sh
. "$(dirname "$0")/lib.sh"

cd "$ROOT"
CXX=${CXX:-c++}

case_dir="$TMP_ROOT/hash-configs"
mkdir -p "$case_dir/order" "$case_dir/cache" "$case_dir/both"

# Небольшой модуль, использующий оба варианта хеш-таблиц из pa_common.h.
cat > "$case_dir/probe.C" <<'EOF'
#include <climits>
#include <cstdlib>
#include <cstring>

#include "pa_common.h"

static const uint64_t probe_key[2]={1, 2};

const uint64_t *pa_hash_key() {
	return probe_key;
}

void *pa_fail_alloc(const char *, size_t) {
	std::abort();
}

extern "C" int CORD_cmp(CORD a, CORD b) {
	const char *sa=(const char *)a;
	const char *sb=(const char *)b;
	if(!sa)
		sa="";
	if(!sb)
		sb="";
	return std::strcmp(sa, sb);
}

// Проба не линкует pa_string.C, но хеширует настоящим SipHash, а не generic_hash_code.
HashCode String::Body::get_hash_code() const {
	const char *text=(const char *)get_cord();
	if(!text)
		text="";
	return pa_siphash24(text, std::strlen(text), probe_key);
}

static const char *const keys[]={
	"k0", "k1", "k2", "k3", "k4", "k5", "k6", "k7", "k8", "k9"
};

static void clear_during_iteration(const String::Body &, void *, HASH_STRING<void *> *hash) {
	hash->clear();
}

struct Insert_ctx {
	HASH_STRING<void *> *hash;
	const char *const *names;
	int next;
	int limit;
};

static void insert_during_iteration(const String::Body &, void *, Insert_ctx *ctx) {
	if(ctx->next>=ctx->limit)
		return;
	ctx->hash->put(String::Body(ctx->names[ctx->next]), (void *)(size_t)(ctx->next+1));
	ctx->next++;
}

int main() {
	Hash<int, void *> hash;
	if(hash.put(1, (void *)1) || hash.get(1)!=(void *)1)
		return 1;
	if(!hash.remove(1) || hash.contains(1))
		return 2;

	HASH_STRING<void *> strings;
	if(strings.put(String::Body("key"), (void *)1)
		|| strings.get("key")!=(void *)1)
		return 3;
	if(strings.put(String::Body("other"), (void *)2))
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

	// clear() во время for_each не должен освобождать массив, по которому идёт обход.
	HASH_STRING<void *> iterated;
	for(int i=0; i<10; i++)
		if(iterated.put(String::Body(keys[i]), (void *)(size_t)(i+1)))
			return 8;
	iterated.for_each(clear_during_iteration, &iterated);
	if(iterated.count()!=0 || iterated.contains(String::Body("k0")))
		return 9;

	HASH_STRING<void *> iter2;
	for(int i=0; i<10; i++)
		if(iter2.put(String::Body(keys[i]), (void *)(size_t)(i+1)))
			return 10;
	{
		HASH_STRING<void *>::Iterator it(iter2);
		if(!it)
			return 11;
		iter2.clear();
		while(it)
			it.next();
	}
	if(iter2.count()!=0)
		return 12;

	// Вставка во время for_each не должна перестраивать массив под обходом.
	HASH_STRING<void *> growing;
	for(int i=0; i<3; i++)
		if(growing.put(String::Body(keys[i]), (void *)(size_t)(i+1)))
			return 13;
	Insert_ctx ctx={&growing, keys, 3, 10};
	growing.for_each(insert_during_iteration, &ctx);
	if(ctx.next<6 || growing.count()!=ctx.next)
		return 14;
	for(int i=0; i<ctx.next; i++)
		if(growing.get(String::Body(keys[i]))!=(void *)(size_t)(i+1))
			return 15;
	return 0;
}
EOF

check_order_define() {
	if ! grep -qx '#define HASH_ORDER' parser3/src/include/pa_common.h; then
		echo "hash-configs: pa_common.h no longer defines HASH_ORDER" >&2
		exit 1
	fi
}

check_cache_define() {
	if ! grep -qx '#define HASH_CODE_CACHING' parser3/src/include/pa_string.h; then
		echo "hash-configs: pa_string.h no longer defines HASH_CODE_CACHING" >&2
		exit 1
	fi
}

check_order_define
check_cache_define

# Сборка без HASH_ORDER.
awk '$0 != "#define HASH_ORDER"' parser3/src/include/pa_common.h > "$case_dir/order/pa_common.h"
assert_exit 0 "$CXX" -std=c++17 -Wall -Wextra -Werror \
	-DHAVE_CONFIG_H -Iunit/config -I"$case_dir/order" -Iparser3/src/include \
	-DPA_DEBUG_DISABLE_GC -o "$case_dir/probe-order" "$case_dir/probe.C"
assert_exit 0 "$case_dir/probe-order"

# Сборка без HASH_CODE_CACHING: копии pa_common/pa_hash/pa_string должны быть вместе.
awk '$0 != "#define HASH_CODE_CACHING"' parser3/src/include/pa_string.h > "$case_dir/cache/pa_string.h"
cp parser3/src/include/pa_common.h parser3/src/include/pa_hash.h "$case_dir/cache/"
assert_exit 0 "$CXX" -std=c++17 -Wall -Wextra -Werror \
	-DHAVE_CONFIG_H -Iunit/config -I"$case_dir/cache" -Iparser3/src/include \
	-DPA_DEBUG_DISABLE_GC -o "$case_dir/probe-cache" "$case_dir/probe.C"
assert_exit 0 "$case_dir/probe-cache"

# Сборка без обоих флагов: копии pa_common/pa_hash/pa_string должны быть вместе.
cp "$case_dir/order/pa_common.h" "$case_dir/cache/pa_string.h" parser3/src/include/pa_hash.h "$case_dir/both/"
assert_exit 0 "$CXX" -std=c++17 -Wall -Wextra -Werror \
	-DHAVE_CONFIG_H -Iunit/config -I"$case_dir/both" -Iparser3/src/include \
	-DPA_DEBUG_DISABLE_GC -o "$case_dir/probe-both" "$case_dir/probe.C"
assert_exit 0 "$case_dir/probe-both"

finish hash-configs
