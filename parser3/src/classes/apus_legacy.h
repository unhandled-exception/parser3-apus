/** @file
	Parser: @b apus/legacy parser class (temporary migration bridge).

	Copyright (c) 2026 Oleg Volchkov (https://unhandled-exception.ru)
	Authors: Oleg Volchkov <oleg@volchkov.net>
*/

#ifndef PA_APUS_LEGACY_CLASS_H
#define PA_APUS_LEGACY_CLASS_H

#define IDENT_APUS_LEGACY_H "$Id$"

#include "classes.h"

class MLegacy: public Methoded {
public:
	MLegacy();

public: // Methoded
	/// only ^apus/legacy:pg-aes-* calls; no object instances
	bool used_directly() { return false; }
};

// global variables

extern Methoded* apus_legacy_class;

/// user-facing stateless class: ^apus/legacy:pg-aes-encrypt[...]
class VLegacy: public VStateless_class {
public: // Value
	override const char* type() const { return "apus/legacy"; }

public: // usage
	VLegacy(): VStateless_class(apus_legacy_class) {}
};

#endif
