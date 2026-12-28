/** @file
	Microbenchmark of the Parser3 hash table index and a simple open-addressed
	index with cached 64-bit keyed hash codes.

	Not part of the unit test gate: run with `make -C unit bench-hash`.
*/

#include <climits>
#include <cstdlib>

#include "pa_common.h"
#include "pa_siphash.h"

#include <chrono>
#include <cstdio>
#include <vector>

static const uint64_t bench_key[2]={
	0x0706050403020100ULL,
	0x0f0e0d0c0b0a0908ULL
};

const uint64_t *pa_hash_key() {
	return bench_key;
}

void *pa_fail_alloc(const char*, size_t) {
	std::abort();
}

struct Key {
	int value;
	HashCode code;

	Key() : value(0), code(0) {}
	explicit Key(int avalue) : value(avalue), code(hash_code(avalue)) {}
};

inline bool operator==(const Key &a, const Key &b) {
	return a.value==b.value;
}

inline HashCode hash_code(const Key &key) {
	return key.code;
}

static volatile unsigned long long sink=0;

static double now_ms() {
	using namespace std::chrono;
	return duration<double, std::milli>(steady_clock::now().time_since_epoch()).count();
}

struct ChainNode {
	Key key;
	int value;
	ChainNode *next;
};

class OpenIndex {
public:
	struct Item {
		Key key;
		int value;
	};

	OpenIndex() : mask(0), live(0), probes(0) {}

	void build(const std::vector<Item> &items, double &avg_probe) {
		size_t capacity=1;
		while(capacity<items.size()*2)
			capacity<<=1;
		slots.assign(capacity, -1);
		mask=capacity-1;
		live=0;
		for(size_t i=0; i<items.size(); i++)
			insert(items[i], i, probes);
		avg_probe=0;
		for(size_t i=0; i<items.size(); i++){
			unsigned long p=0;
			size_t slot=items[i].key.code&mask;
			while(slots[slot]!=static_cast<int>(i)){
				slot=(slot+1)&mask;
				p++;
			}
			avg_probe+=p+1;
		}
		if(!items.empty())
			avg_probe/=(double)items.size();
	}

	int find(const Key &key) const {
		size_t slot=key.code&mask;
		for(;;){
			int index=slots[slot];
			if(index<0)
				return -1;
			if(nodes[index].key==key)
				return nodes[index].value;
			slot=(slot+1)&mask;
		}
	}

	void clear_nodes() {
		nodes.clear();
	}

	void add_node(const Item &item, size_t index) {
		if(index==nodes.size())
			nodes.push_back(item);
		else if(index<nodes.size())
			nodes[index]=item;
	}

	void insert(const Item &item, size_t index, unsigned long &probe_count) {
		size_t slot=item.key.code&mask;
		while(slots[slot]>=0){
			slot=(slot+1)&mask;
			probe_count++;
		}
		slots[slot]=static_cast<int>(index);
		live++;
	}

private:
	std::vector<Item> nodes;
	std::vector<int> slots;
	size_t mask;
	size_t live;
	unsigned long probes;
};

static void bench_ordered_hash(size_t n, int repeats) {
	double insert_ms=0, lookup_ns=0, miss_ns=0, erase_ms=0, iterate_ms=0;
	unsigned long long checksum=0;
	for(int repeat=0; repeat<repeats; repeat++){
		OrderedHash<Key, int> hash;
		double start=now_ms();
		for(size_t i=0; i<n; i++)
			hash.put(Key(static_cast<int>(i)), static_cast<int>(i+1));
		insert_ms+=now_ms()-start;

		start=now_ms();
		for(int round=0; round<4; round++)
			for(size_t i=0; i<n; i++)
				checksum+=static_cast<unsigned long long>(hash.get(Key(static_cast<int>(i))));
		lookup_ns+=(now_ms()-start)*1000000.0/(double)(n*4);

		start=now_ms();
		for(size_t i=0; i<n; i++)
			checksum+=static_cast<unsigned long long>(hash.get(Key(static_cast<int>(n+i))));
		miss_ns+=(now_ms()-start)*1000000.0/(double)n;

		start=now_ms();
		for(size_t i=0; i<n/2; i++)
			hash.remove(Key(static_cast<int>(i)));
		erase_ms+=now_ms()-start;

		start=now_ms();
		hash.for_each<unsigned long long *>([](Key, int value, unsigned long long *info){
			*info+=static_cast<unsigned long long>(value);
		}, &checksum);
		iterate_ms+=now_ms()-start;
	}
	insert_ms/=repeats;
	lookup_ns/=repeats;
	miss_ns/=repeats;
	erase_ms/=repeats;
	iterate_ms/=repeats;
	sink+=checksum;
	printf("ordered_hash n=%zu insert_ms=%.3f lookup_ns=%.2f miss_ns=%.2f erase_ms=%.3f iterate_ms=%.3f\n",
		n, insert_ms, lookup_ns, miss_ns, erase_ms, iterate_ms);
}

static void bench_open_index(size_t n, int repeats) {
	std::vector<OpenIndex::Item> items;
	items.reserve(n);
	for(size_t i=0; i<n; i++){
		OpenIndex::Item item;
		item.key=Key(static_cast<int>(i));
		item.value=static_cast<int>(i+1);
		items.push_back(item);
	}
	double lookup_ns=0, miss_ns=0;
	double avg_probe=0;
	unsigned long long checksum=0;
	for(int repeat=0; repeat<repeats; repeat++){
		OpenIndex index;
		index.clear_nodes();
		for(size_t i=0; i<n; i++)
			index.add_node(items[i], i);
		index.build(items, avg_probe);

		double start=now_ms();
		for(int round=0; round<4; round++)
			for(size_t i=0; i<n; i++){
				Key key(static_cast<int>(i));
				checksum+=static_cast<unsigned long long>(index.find(key));
			}
		lookup_ns+=(now_ms()-start)*1000000.0/(double)(n*4);

		start=now_ms();
		for(size_t i=0; i<n; i++){
			Key key(static_cast<int>(n+i));
			checksum+=static_cast<unsigned long long>(index.find(key));
		}
		miss_ns+=(now_ms()-start)*1000000.0/(double)n;
	}
	lookup_ns/=repeats;
	miss_ns/=repeats;
	sink+=checksum;
	printf("open_index n=%zu lookup_ns=%.2f miss_ns=%.2f avg_probe=%.2f\n",
		n, lookup_ns, miss_ns, avg_probe);
}

int main(int argc, char **argv) {
	size_t n=100000;
	int repeats=3;
	if(argc>1)
		n=static_cast<size_t>(strtoul(argv[1], NULL, 10));
	if(argc>2)
		repeats=atoi(argv[2]);
	if(n<1000 || repeats<1){
		fprintf(stderr, "usage: %s [entries>=1000] [repeats>=1]\n", argv[0]);
		return 2;
	}
	bench_ordered_hash(n, repeats);
	bench_open_index(n, repeats);
	fprintf(stderr, "sink=%llu\n", sink);
	return 0;
}
