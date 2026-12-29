/** @file
	Parser: keyed SipHash-2-4 helpers.

	Copyright (c) 2026 Oleg Volchkov (https://unhandled-exception.ru)
*/

#ifndef PA_SIPHASH_H
#define PA_SIPHASH_H

#include <stddef.h>
#include <stdint.h>
#include <string.h>

#include "pa_types.h"

typedef uint64_t HashCode;

/// Splits the process hash secret into two 64-bit keys.
void pa_hash_init();
const uint64_t *pa_hash_key();

class PaSipHash {
public:
	explicit PaSipHash(const uint64_t key[2]) :
		v0(0x736f6d6570736575ULL ^ key[0]),
		v1(0x646f72616e646f6dULL ^ key[1]),
		v2(0x6c7967656e657261ULL ^ key[0]),
		v3(0x7465646279746573ULL ^ key[1]),
		tail_length(0),
		total_length(0) {}

	void update(const void *data, size_t size) {
		const unsigned char *p=static_cast<const unsigned char *>(data);
		total_length=(total_length+(unsigned int)(size & 0xFF)) & 0xFF;

		while(size){
			if(!tail_length && size>=8){
				while(size>=8){
					compress(load64(p));
					p+=8;
					size-=8;
				}
				continue;
			}

			size_t take=8-tail_length;
			if(take>size)
				take=size;
			memcpy(tail+tail_length, p, take);
			tail_length+=take;
			p+=take;
			size-=take;

			if(tail_length==8){
				compress(load64(tail));
				tail_length=0;
			}
		}
	}

	uint64_t final() const {
		uint64_t b=((uint64_t)total_length)<<56;
		for(size_t i=0; i<tail_length; i++)
			b|=((uint64_t)tail[i])<<(8*i);

		uint64_t fv0=v0, fv1=v1, fv2=v2, fv3=v3;
		fv3^=b;
		sipround(fv0, fv1, fv2, fv3);
		sipround(fv0, fv1, fv2, fv3);
		fv0^=b;
		fv2^=0xff;
		sipround(fv0, fv1, fv2, fv3);
		sipround(fv0, fv1, fv2, fv3);
		sipround(fv0, fv1, fv2, fv3);
		sipround(fv0, fv1, fv2, fv3);
		return fv0^fv1^fv2^fv3;
	}

private:
	uint64_t v0, v1, v2, v3;
	unsigned char tail[8];
	size_t tail_length;
	unsigned int total_length;

	static uint64_t rotl(uint64_t value, unsigned int bits) {
		return (value<<bits)|(value>>(64-bits));
	}

	static uint64_t load64(const unsigned char *p) {
#if defined(PA_LITTLE_ENDIAN)
		uint64_t value;
		memcpy(&value, p, sizeof(value));
		return value;
#else
		return ((uint64_t)p[0])
			|((uint64_t)p[1]<<8)
			|((uint64_t)p[2]<<16)
			|((uint64_t)p[3]<<24)
			|((uint64_t)p[4]<<32)
			|((uint64_t)p[5]<<40)
			|((uint64_t)p[6]<<48)
			|((uint64_t)p[7]<<56);
#endif
	}

	static void sipround(uint64_t &v0, uint64_t &v1, uint64_t &v2, uint64_t &v3) {
		v0+=v1; v1=rotl(v1, 13); v1^=v0; v0=rotl(v0, 32);
		v2+=v3; v3=rotl(v3, 16); v3^=v2;
		v0+=v3; v3=rotl(v3, 21); v3^=v0;
		v2+=v1; v1=rotl(v1, 17); v1^=v2; v2=rotl(v2, 32);
	}

	void compress(uint64_t m) {
		v3^=m;
		sipround(v0, v1, v2, v3);
		sipround(v0, v1, v2, v3);
		v0^=m;
	}
};

inline uint64_t pa_siphash24(const void *data, size_t size, const uint64_t key[2]) {
	PaSipHash state(key);
	state.update(data, size);
	return state.final();
}

#endif // PA_SIPHASH_H
