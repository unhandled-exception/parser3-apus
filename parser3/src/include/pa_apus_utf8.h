/** @file
	Parser: UTF-8 validation, decoding and scanning helpers.

	Copyright (c) 2026 Oleg Volchkov (https://unhandled-exception.ru)
*/

#ifndef PA_APUS_UTF8_H
#define PA_APUS_UTF8_H

#include <stddef.h>
#include <stdint.h>
#include <string.h>

namespace pa_apus_utf8 {

static const uint32_t utf8_offsets[6]={
	0, 0x3080, 0xE2080, 0x3C82080, 0xFA082080, 0x82082080
};

// Returns the length of a valid UTF-8 sequence at p, or 0 for NUL or an invalid sequence.
// Validation is strict: overlong encodings, surrogates and values above U+10FFFF are rejected.
static inline unsigned valid_step(const unsigned char* p, const unsigned char* end) {
	if(!p || p>=end)
		return 0;
	unsigned char b=*p;
	if(b<0x80)
		return b ? 1 : 0;
	if(b<0xC2)
		return 0;
	if(b<0xE0) {
		if(p+1>=end || (p[1]&0xC0)!=0x80)
			return 0;
		return 2;
	}
	if(b<0xF0) {
		if(p+2>=end)
			return 0;
		unsigned char b1=p[1];
		if((b1&0xC0)!=0x80 || (p[2]&0xC0)!=0x80)
			return 0;
		if((b==0xE0 && b1<0xA0) || (b==0xED && b1>=0xA0))
			return 0;
		return 3;
	}
	if(b<0xF5) {
		if(p+3>=end)
			return 0;
		unsigned char b1=p[1];
		if((b1&0xC0)!=0x80 || (p[2]&0xC0)!=0x80 || (p[3]&0xC0)!=0x80)
			return 0;
		if((b==0xF0 && b1<0x90) || (b==0xF4 && b1>=0x90))
			return 0;
		return 4;
	}
	return 0;
}

// Decodes a sequence with the legacy Parser3 gUTFBytes lookup and advances p.
// Callers must ensure trailingBytes+1 bytes are available.
static inline uint32_t decode_bytes(const unsigned char*& p, unsigned int trailingBytes) {
	if(trailingBytes>5) // defensive guard: utf8_offsets has only 6 entries
		trailingBytes=5;
	uint32_t value=0;
	switch(trailingBytes) {
	case 5:
		value+=*p++; value<<=6;
		[[fallthrough]];
	case 4:
		value+=*p++; value<<=6;
		[[fallthrough]];
	case 3:
		value+=*p++; value<<=6;
		[[fallthrough]];
	case 2:
		value+=*p++; value<<=6;
		[[fallthrough]];
	case 1:
		value+=*p++; value<<=6;
		[[fallthrough]];
	case 0:
		value+=*p++;
	}
	return value-utf8_offsets[trailingBytes];
}

// Byte-wise NUL detection for the SWAR ASCII fast path (endianness-independent).
static inline bool has_zero_byte(uint64_t v) {
	return ((v - 0x0101010101010101ULL) & ~v & 0x8080808080808080ULL)!=0;
}

// Counts leading bytes in [0x01, 0x7F], bounded by end and max_chars.
// 8-byte chunks are loaded with memcpy to avoid alignment and aliasing issues.
static inline size_t ascii_run_length(const unsigned char* ptr, const unsigned char* end, size_t max_chars) {
	const unsigned char* start=ptr;
	while(max_chars>=8 && ptr+8<=end) {
		uint64_t v;
		memcpy(&v, ptr, 8);
		if((v & 0x8080808080808080ULL) || has_zero_byte(v))
			break;
		ptr+=8;
		max_chars-=8;
	}
	while(max_chars && ptr<end && *ptr && *ptr<0x80) {
		ptr++;
		max_chars--;
	}
	return (size_t)(ptr-start);
}

static inline bool ascii_alnum(unsigned char c) {
	return (c>='0' && c<='9') || (c>='A' && c<='Z') || (c>='a' && c<='z');
}

// Characters that must be percent-escaped by Charset::escape().
static inline bool need_escape(unsigned char c) {
	if(c>127)
		return true;
	return !(
		ascii_alnum(c)
		|| c=='*' || c=='@' || c=='-' || c=='_' || c=='+' || c=='.' || c=='/'
	);
}

// Characters that must be escaped by Charset::escape_JSON() and JSON untaint.
static inline bool need_json_escape(unsigned char c) {
	switch(c) {
	case '\n': case '"': case '\\': case '/':
	case '\t': case '\r': case '\b': case '\f':
		return true;
	default:
		return false;
	}
}

} // namespace pa_apus_utf8

#endif
