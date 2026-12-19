#include <csignal>
#include <cstdlib>
#include <ctime>

#include "pa_os.h"
#include "test.h"

#ifdef __APPLE__
#include "pa_memory.h"

// pa_os.C on macOS allocates timer state through Parser3 pa_memory.h; the
// standalone unit build compiles it with PA_DEBUG_DISABLE_GC and only needs
// the never-called allocation failure hook.
void *pa_fail_alloc(const char* what, size_t size) {
	(void)what;
	(void)size;
	std::abort();
}
#endif

static volatile std::sig_atomic_t fired = 0;

static void handler(int) {
	fired++;
}

static int ticks() {
	return (int)fired;
}

int main() {
#ifndef __APPLE__
	TEST_SKIP("timer (not macOS)");
#endif

	pa_timer timer;

	fired = 0;
	if(!pa_timer_start(&timer, 1, 0, handler))
		TEST_SKIP("timer");

	pa_sleep(0, 800000);
	CHECK_EQ(ticks(), 0);
	pa_sleep(0, 400000);
	CHECK_EQ(ticks(), 1);
	pa_timer_stop(timer);
	pa_sleep(0, 300000);
	CHECK_EQ(ticks(), 1);

	fired = 0;
	if(!pa_timer_start(&timer, 1, 0, handler))
		TEST_SKIP("timer before fire");
	pa_sleep(0, 500000);
	pa_timer_stop(timer);
	pa_sleep(0, 800000);
	CHECK_EQ(ticks(), 0);

	fired = 0;
	if(!pa_timer_start(&timer, 1, 1, handler))
		TEST_SKIP("timer interval");
	pa_sleep(1, 300000);
	CHECK_EQ(ticks(), 1);
	pa_sleep(1, 300000);
	CHECK_EQ(ticks(), 2);
	pa_timer_stop(timer);

	fired = 0;
	if(!pa_timer_start(&timer, 1, 0, handler))
		TEST_SKIP("timer cancel");
	pa_timer_stop(timer);
	pa_sleep(1, 200000);
	CHECK_EQ(ticks(), 0);

	TEST_DONE("timer");
}
