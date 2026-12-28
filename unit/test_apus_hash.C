#include <climits>
#include <cstdlib>

#include <vector>

#include "pa_common.h"
#include "pa_siphash.h"

#include "test.h"

static const uint64_t test_key[2]={
	0x0706050403020100ULL,
	0x0f0e0d0c0b0a0908ULL
};

const uint64_t *pa_hash_key() {
	return test_key;
}

void *pa_fail_alloc(const char*, size_t) {
	std::abort();
}

static void test_siphash_reference_vectors() {
	static const uint64_t expected[33]={
		0x726fdb47dd0e0e31ULL, 0x74f839c593dc67fdULL,
		0x0d6c8009d9a94f5aULL, 0x85676696d7fb7e2dULL,
		0xcf2794e0277187b7ULL, 0x18765564cd99a68dULL,
		0xcbc9466e58fee3ceULL, 0xab0200f58b01d137ULL,
		0x93f5f5799a932462ULL, 0x9e0082df0ba9e4b0ULL,
		0x7a5dbbc594ddb9f3ULL, 0xf4b32f46226bada7ULL,
		0x751e8fbc860ee5fbULL, 0x14ea5627c0843d90ULL,
		0xf723ca908e7af2eeULL, 0xa129ca6149be45e5ULL,
		0x3f2acc7f57c29bdbULL, 0x699ae9f52cbe4794ULL,
		0x4bc1b3f0968dd39cULL, 0xbb6dc91da77961bdULL,
		0xbed65cf21aa2ee98ULL, 0xd0f2cbb02e3b67c7ULL,
		0x93536795e3a33e88ULL, 0xa80c038ccd5ccec8ULL,
		0xb8ad50c6f649af94ULL, 0xbce192de8a85b8eaULL,
		0x17d835b85bbb15f3ULL, 0x2f2e6163076bcfadULL,
		0xde4daaaca71dc9a5ULL, 0xa6a2506687956571ULL,
		0xad87a3535c49ef28ULL, 0x32d892fad841c342ULL,
		0x7127512f72f27cceULL
	};

	unsigned char input[33];
	for(size_t i=0; i<sizeof(input); i++)
		input[i]=(unsigned char)i;

	for(size_t length=0; length<=32; length++)
		CHECK_EQ(pa_siphash24(input, length, test_key), expected[length]);
}

static void test_siphash_streaming() {
	const char *input="0123456789abcdef0123456789abcdef";
	const size_t length=strlen(input);
	const uint64_t direct=pa_siphash24(input, length, test_key);

	for(size_t split=0; split<=length; split++){
		PaSipHash state(test_key);
		state.update(input, split);
		state.update(input+split, length-split);
		CHECK_EQ(state.final(), direct);
	}

	PaSipHash bytewise(test_key);
	for(size_t i=0; i<length; i++)
		bytewise.update(input+i, 1);
	CHECK_EQ(bytewise.final(), direct);
}

static void test_siphash_is_keyed() {
	const char old_collision_a[]=" 0";
	const char old_collision_b[]="! ";

	CHECK(pa_siphash24(old_collision_a, 2, test_key) != pa_siphash24(old_collision_b, 2, test_key));

	const uint64_t other_key[2]={
		0x8f0e0d0c0b0a0908ULL,
		0x1716151413121110ULL
	};
	CHECK(pa_siphash24("same", 4, test_key) != pa_siphash24("same", 4, other_key));
}

class ProbeHash: public OrderedHash<int, int> {
	typedef OrderedHash<int, int> Base;
	std::vector<Pair *> detached;
public:
	~ProbeHash() {
		for(size_t i=0; i<detached.size(); i++)
			delete detached[i];
	}

	void record_removed(int key) {
		const HashCode code=hash_code(key);
		int index=(int)(code%(HashCode)allocated);
		for(Pair *pair=refs[index]; pair; pair=pair->link)
			if(pair->code==code && pair->key==key) {
				detached.push_back(pair);
				return;
			}
	}

	void record_all() {
		for(int i=0; i<allocated; i++)
			for(Pair *pair=refs[i]; pair; pair=pair->link)
				detached.push_back(pair);
	}

	bool remove_key(int key) {
		record_removed(key);
		return remove(key);
	}

	void clear_and_record() {
		record_all();
		clear();
	}

	int capacity() const { return allocated; }

	int max_chain() const {
		int result=0;
		for(int i=0; i<allocated; i++){
			int length=0;
			for(Pair *pair=refs[i]; pair; pair=pair->link)
				length++;
			if(length>result)
				result=length;
		}
		return result;
	}

	int probes(int key) const {
		const HashCode code=hash_code(key);
		int index=(int)(code % allocated);
		int result=1;
		for(Pair *pair=refs[index]; pair; pair=pair->link){
			if(pair->code==code && pair->key==key)
				return result;
			result++;
		}
		return result;
	}

	void *first_pair() const { return first; }
	int pair_key(const void *pair) const { return static_cast<const Pair *>(pair)->key; }
	void *pair_next(const void *pair) const { return static_cast<const Pair *>(pair)->next; }

	void order_keys(int *keys, int &count) const {
		count=0;
		for(Pair *pair=first; pair; pair=pair->next)
			keys[count++]=pair->key;
	}
};

static void test_lifecycle_expand_after_lookup() {
	ProbeHash hash;
	for(int i=0; i<4; i++)
		hash.put(i, i+1);

	CHECK_EQ(hash.capacity(), 5);
	CHECK_EQ(hash.count(), 4);

	for(int i=0; i<100; i++)
		CHECK(hash.put(0, i+1));
	CHECK_EQ(hash.capacity(), 5);

	CHECK(!hash.put(4, 5));
	CHECK(hash.capacity()>5);
	CHECK_EQ(hash.count(), 5);
}

static void test_lifecycle_delete_shrink_and_order() {
	ProbeHash hash;
	for(int i=0; i<1000; i++)
		hash.put(i, i+1);

	const int grown_capacity=hash.capacity();
	CHECK(grown_capacity>1000);
	CHECK_EQ(hash.count(), 1000);

	for(int i=0; i<998; i++)
		CHECK(hash.remove_key(i));

	CHECK_EQ(hash.count(), 2);
	CHECK(hash.capacity()<grown_capacity);
	CHECK(hash.capacity()<=19);
	CHECK_EQ(hash.get(998), 999);
	CHECK_EQ(hash.get(999), 1000);
	CHECK(!hash.contains(0));

	int keys[4], count=0;
	hash.order_keys(keys, count);
	CHECK_EQ(count, 2);
	CHECK_EQ(keys[0], 998);
	CHECK_EQ(keys[1], 999);

	CHECK(hash.put(998, 1999));
	CHECK_EQ(hash.get(998), 1999);
	hash.order_keys(keys, count);
	CHECK_EQ(count, 2);
	CHECK_EQ(keys[0], 998);
	CHECK_EQ(keys[1], 999);

	hash.put(1000, 1001);
	hash.order_keys(keys, count);
	CHECK_EQ(count, 3);
	CHECK_EQ(keys[0], 998);
	CHECK_EQ(keys[1], 999);
	CHECK_EQ(keys[2], 1000);
}

static void test_lifecycle_clear() {
	ProbeHash hash;
	for(int i=0; i<1000; i++)
		hash.put(i, i+1);
	CHECK(hash.capacity()>1000);

	hash.clear_and_record();
	CHECK_EQ(hash.count(), 0);
	CHECK_EQ(hash.capacity(), 5);

	int keys[2], count=0;
	hash.order_keys(keys, count);
	CHECK_EQ(count, 0);
	CHECK(!hash.contains(0));

	hash.put(42, 43);
	CHECK_EQ(hash.get(42), 43);
	CHECK_EQ(hash.count(), 1);
}

static void test_foreach_delete_semantics() {
	ProbeHash first_case;
	first_case.put(1, 1);
	first_case.put(2, 2);
	first_case.put(3, 3);

	void *current=first_case.first_pair();
	CHECK_EQ(first_case.pair_key(current), 1);
	first_case.remove_key(1);
	void *deleted_next=first_case.pair_next(current);
	CHECK_EQ(first_case.pair_key(deleted_next), 2);
	first_case.remove_key(2);
	CHECK_EQ(first_case.pair_next(current), deleted_next);
	CHECK_EQ(first_case.pair_key(first_case.pair_next(deleted_next)), 3);

	ProbeHash second_case;
	second_case.put(1, 1);
	second_case.put(2, 2);
	second_case.put(3, 3);
	current=second_case.first_pair();
	second_case.remove_key(2);
	second_case.remove_key(1);
	CHECK_EQ(second_case.pair_key(second_case.pair_next(current)), 3);
}

static void test_fixed_seed_distribution() {
	ProbeHash hash;
	for(int i=0; i<4000; i++)
		hash.put(i, i+1);

	CHECK_EQ(hash.count(), 4000);
	CHECK(hash.capacity()>4000);
	CHECK(hash.max_chain()<=16);
	CHECK(hash.probes(1234)<=4);
}

class ProbeUnorderedHash: public Hash<int, int> {
	typedef Hash<int, int> Base;
	std::vector<Pair *> detached;
public:
	~ProbeUnorderedHash() {
		for(size_t i=0; i<detached.size(); i++)
			delete detached[i];
	}

	void record_removed(int key) {
		const HashCode code=hash_code(key);
		int index=(int)(code%(HashCode)allocated);
		for(Pair *pair=refs[index]; pair; pair=pair->link)
			if(pair->code==code && pair->key==key) {
				detached.push_back(pair);
				return;
			}
	}

	void record_all() {
		for(int i=0; i<allocated; i++)
			for(Pair *pair=refs[i]; pair; pair=pair->link)
				detached.push_back(pair);
	}

	bool remove_key(int key) {
		record_removed(key);
		return Base::remove(key);
	}

	void clear_and_record() {
		record_all();
		Base::clear();
	}
};

static void test_unordered_hash() {
	ProbeUnorderedHash hash;
	for(int i=0; i<100; i++)
		CHECK(!hash.put(i, i+1));
	CHECK_EQ(hash.count(), 100);
	CHECK_EQ(hash.get(42), 43);
	CHECK(hash.contains(99));
	CHECK(!hash.contains(100));
	CHECK(hash.put(42, 143));
	CHECK_EQ(hash.get(42), 143);
	CHECK(hash.remove_key(42));
	CHECK(!hash.contains(42));
	CHECK_EQ(hash.count(), 99);
	hash.clear_and_record();
	CHECK_EQ(hash.count(), 0);
}

int main() {
	test_siphash_reference_vectors();
	test_siphash_streaming();
	test_siphash_is_keyed();
	test_lifecycle_expand_after_lookup();
	test_lifecycle_delete_shrink_and_order();
	test_lifecycle_clear();
	test_foreach_delete_semantics();
	test_fixed_seed_distribution();
	test_unordered_hash();
	TEST_DONE("apus hash");
}
