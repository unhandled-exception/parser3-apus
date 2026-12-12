/** @file
	Parser: @b apus/legacy parser class decls.

	Copyright (c) 2026 Oleg Volchkov (https://unhandled-exception.ru)
	Authors: Oleg Volchkov <oleg@volchkov.net>
*/

#ifndef PA_VAPUS_LEGACY_H
#define PA_VAPUS_LEGACY_H

#define IDENT_PA_VAPUS_LEGACY_H "$Id$"

#include "classes.h"

extern Methoded* apus_legacy_class;

/// user-facing stateless class: ^apus/legacy:pg-aes-encrypt[...]
class VLegacy: public VStateless_class {
public: // Value
	override const char* type() const { return "apus/legacy"; }

public: // usage
	VLegacy(): VStateless_class(apus_legacy_class) {}
};

#endif
