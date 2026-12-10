/** @file
	Parser: @b crypto parser class.

	Copyright (c) 2001-2026 Art. Lebedev Studio (https://www.artlebedev.com)
	Authors: Oleg Volchkov <oleg@volchkov.net>, Konstantin Morshnev <moko@design.ru>
*/

#ifndef PA_CRYPTO_CLASS_H
#define PA_CRYPTO_CLASS_H

#define IDENT_CRYPTO_H "$Id$"

#include "classes.h"

class MCrypto: public Methoded {
public:
	MCrypto();

public: // Methoded
	/// only ^crypto:aes-* calls; no crypto::create or object instances
	bool used_directly() { return false; }
};

// global variables

extern Methoded* crypto_class;

/// user-facing stateless class, like VMath: ^crypto:aes-encrypt[...]
class VCrypto: public VStateless_class {
public: // Value
	override const char* type() const { return "crypto"; }

public: // usage
	VCrypto(): VStateless_class(crypto_class) {}
};

#endif
