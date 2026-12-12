/** @file
	Parser: @b apus/crypto parser class decls.

	Copyright (c) 2026 Oleg Volchkov (https://unhandled-exception.ru)
	Authors: Oleg Volchkov <oleg@volchkov.net>
*/

#ifndef PA_VAPUS_CRYPTO_H
#define PA_VAPUS_CRYPTO_H

#define IDENT_PA_VAPUS_CRYPTO_H "$Id$"

#include "classes.h"

extern Methoded* apus_crypto_class;

/// user-facing stateless class, like VMath: ^apus/crypto:aes-encrypt[...]
class VApusCrypto: public VStateless_class {
public: // Value
	override const char* type() const { return "apus/crypto"; }

public: // usage
	VApusCrypto(): VStateless_class(apus_crypto_class) {}
};

#endif
