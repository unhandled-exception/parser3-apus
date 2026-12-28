/** @file
	Parser: inline-storage hash decls.

	Copyright (c) 2001-2026 Art. Lebedev Studio (https://www.artlebedev.com)
	Authors: Konstantin Morshnev <moko@design.ru>
*/

#ifndef PA_INLINE_HASH_H
#define PA_INLINE_HASH_H

#define IDENT_PA_INLINE_HASH_H "$Id: pa_inline_hash.h,v 1.8 2026/05/28 14:29:56 moko Exp $"

#include "pa_hash.h"

#define PA_INLINE_HASH_N 13  // Low overflow rate, high first-hit ratio
#define PA_PROBE_LIMIT 8     // Prevents long probe chains from degrading the inline table

// Linear-probing inline hash with PA_INLINE_HASH_N slots before overflow to HASH_STRING<V>.
// Iteration follows insertion order: inline keys in an explicit order array, then overflow keys.

template<typename V> class InlineHashString: public PA_Object {
public:

	InlineHashString() : foverflow(0), forder_count(0) {
		memset(fkeys, 0, sizeof(fkeys));
	}

	~InlineHashString() {
#ifdef USE_DESTRUCTORS
		if(foverflow) delete foverflow;
#endif
	}

	V get(const String& name) const {
		const String::Body& nb = name;
		const HashCode hash = nb.get_hash_code();
		int i = (int)(hash % PA_INLINE_HASH_N);

		for(int n = 0; n < PA_PROBE_LIMIT; n++) {
			if(!fkeys[i])
				break;
			if(fkeys[i]->get_hash_code() == hash && *fkeys[i] == nb)
				return fvalues[i];
			if(n < PA_PROBE_LIMIT-1){
				if(++i >= PA_INLINE_HASH_N)
					i = 0;
			}
		}
		return foverflow ? foverflow->get(name) : 0;
	}

	bool put(const String& name, V value) {
		const String::Body& nb = name;
		const HashCode hash = nb.get_hash_code();
		int i = (int)(hash % PA_INLINE_HASH_N);

		for(int n = 0; n < PA_PROBE_LIMIT; n++) {
			if(!fkeys[i])
				break;
			if(fkeys[i]->get_hash_code() == hash && *fkeys[i] == nb) {
				fvalues[i] = value;
				return true;
			}
			if(n < PA_PROBE_LIMIT-1){
				if(++i >= PA_INLINE_HASH_N)
					i = 0;
			}
		}

		if(foverflow)
			return foverflow->put(name, value);

		if(!fkeys[i]) {
			fkeys[i] = &nb;
			fvalues[i] = value;
			forder[forder_count++] = (unsigned char)i;
			return false;
		}

		foverflow = new HASH_STRING<V>();
		return foverflow->put(name, value);
	}

	bool put_replaced(const String& name, V value) {
		const String::Body& nb = name;
		const HashCode hash = nb.get_hash_code();
		int i = (int)(hash % PA_INLINE_HASH_N);

		for(int n = 0; n < PA_PROBE_LIMIT; n++) {
			if(!fkeys[i])
				break;
			if(fkeys[i]->get_hash_code() == hash && *fkeys[i] == nb) {
				fvalues[i] = value;
				return true;
			}
			if(n < PA_PROBE_LIMIT-1){
				if(++i >= PA_INLINE_HASH_N)
					i = 0;
			}
		}
		return foverflow ? foverflow->put_replaced(name, value) : false;
	}

	template<typename I> void for_each(void callback(const String::Body&, V, I), I info) const {
		for(int n = 0; n < forder_count; n++) {
			int slot = forder[n];
			callback(*fkeys[slot], fvalues[slot], info);
		}
		if(foverflow)
			foverflow->for_each(callback, info);
	}

private:
	HASH_STRING<V>* foverflow;
	const String::Body* fkeys[PA_INLINE_HASH_N];  // NULL=empty, initialized in constructor
	V fvalues[PA_INLINE_HASH_N];
	unsigned char forder[PA_INLINE_HASH_N];
	unsigned char forder_count;

};

#endif // PA_INLINE_HASH_H
