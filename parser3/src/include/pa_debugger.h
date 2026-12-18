/** @file
	Parser: built-in debugger interface.

	Copyright (c) 2026 Oleg Volchkov (https://unhandled-exception.ru)
	Authors: Oleg Volchkov <oleg@volchkov.net>
*/

#ifndef PA_DEBUGGER_H
#define PA_DEBUGGER_H

#define IDENT_PA_DEBUGGER_H "$Id: pa_debugger.h,v 1.1 2026/12/18 00:00:00 apus Exp $"

#include "pa_types.h"

class Request;
class Debugger_thread;

/// activates debugger from PARSER3_DEBUG_* environment variables, if any
void debugger_activate_from_env();
void debugger_set_config_file(const char* path);

#ifdef PA_WITH_DEBUGGER

Debugger_thread* debugger_attach_request(Request* r);
void debugger_detach_request(Debugger_thread* thread, Request* r);
void debugger_begin_target(Debugger_thread* thread);
void debugger_origin_on(Debugger_thread* thread, uint file_no, uint line, uint col);

#endif

#endif
