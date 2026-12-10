/** @file
	Parser: @b crypto parser class.

	Copyright (c) 2001-2026 Art. Lebedev Studio (https://www.artlebedev.com)
	Authors: Oleg Volchkov <oleg@volchkov.net>, Konstantin Morshnev <moko@design.ru>
*/

#include "crypto.h"

#include "pa_vmethod_frame.h"

volatile const char * IDENT_CRYPTO_C="$Id$" IDENT_CRYPTO_H;

// class

DECLARE_CLASS_VAR(crypto, new MCrypto);

// constructor

MCrypto::MCrypto(): Methoded("crypto") {
}
