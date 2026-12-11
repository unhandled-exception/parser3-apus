/** @file
	Parser: @b apus/crypto parser class.

	Copyright (c) 2026 Oleg Volchkov (https://unhandled-exception.ru)
	Authors: Oleg Volchkov <oleg@volchkov.net>
*/

#ifndef PA_APUS_CRYPTO_CLASS_H
#define PA_APUS_CRYPTO_CLASS_H

#define IDENT_APUS_CRYPTO_H "$Id$"

#include "classes.h"

class MApusCrypto: public Methoded {
public:
	MApusCrypto();

public: // Methoded
	/// only ^apus/crypto:aes-* calls; no apus/crypto::create or object instances
	bool used_directly() { return false; }
};

// global variables

extern Methoded* apus_crypto_class;

/// user-facing stateless class, like VMath: ^apus/crypto:aes-encrypt[...]
class VApusCrypto: public VStateless_class {
public: // Value
	override const char* type() const { return "apus/crypto"; }

public: // usage
	VApusCrypto(): VStateless_class(apus_crypto_class) {}
};

#endif
