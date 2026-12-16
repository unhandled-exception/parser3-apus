#include <csignal>
#include <ctime>

#include "pa_os.h"
#include "test.h"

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
