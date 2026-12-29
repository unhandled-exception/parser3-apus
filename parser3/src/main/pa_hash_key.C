/** @file
	Parser: keyed hash secret.

	Copyright (c) 2026 Oleg Volchkov (https://unhandled-exception.ru)
*/

#include "pa_config_includes.h"

#include <climits>

#include "pa_siphash.h"
#include "pa_random.h"
#include "pa_exception.h"

volatile const char * IDENT_PA_HASH_KEY_C="$Id$";

static uint64_t hash_key[2];
static bool hash_key_initialized=false;

void pa_hash_init() {
	if(hash_key_initialized)
		return;
	random_secure(hash_key, sizeof(hash_key));
	hash_key_initialized=true;
}

const uint64_t *pa_hash_key() {
	if(!hash_key_initialized)
		throw Exception(0, 0, "hash key is used before pa_hash_init");
	return hash_key;
}
