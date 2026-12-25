ROOT := ..
PARSER := $(ROOT)/parser3

BUILD ?= build-openssl

CC ?= cc
CXX ?= c++
TARGET_TRIPLET := $(shell $(CXX) -dumpmachine 2>/dev/null)
EXEEXT := $(if $(findstring mingw,$(TARGET_TRIPLET)),.exe)

CRYPTO_DIR := $(PARSER)/src/lib/pa_apus_crypto
MD5_DIR := $(PARSER)/src/lib/md5
POLICY_DIR := $(PARSER)/src/classes
ARGON2_DIR := $(PARSER)/src/lib/argon2

# Vendored OpenSSL is built into lib/openssl by default; OPENSSL_DIR (with
# include/ and lib/) and OPENSSL_LIBDIR remain available as explicit overrides.
UNAME_S := $(shell uname -s 2>/dev/null || echo unknown)
ifeq ($(origin OPENSSL_DIR), undefined)
OPENSSL_DIR := $(ROOT)/lib/openssl
OPENSSL_VENDORED := 1
else
OPENSSL_VENDORED := 0
endif
OPENSSL_CFLAGS := -I$(OPENSSL_DIR)/include
ifeq ($(origin OPENSSL_LIBDIR), undefined)
OPENSSL_LIBDIR := $(OPENSSL_DIR)/lib
endif
OPENSSL_ARCHIVE := $(firstword $(wildcard $(ROOT)/lib_src/openssl-*.tar.gz))
GOST_ENGINE_ARCHIVE := $(firstword $(wildcard $(ROOT)/lib_src/gost-engine-*.tar.gz))
OPENSSL_VERSION := $(patsubst openssl-%.tar.gz,%,$(notdir $(OPENSSL_ARCHIVE)))
GOST_ENGINE_VERSION := $(patsubst gost-engine-%.tar.gz,%,$(notdir $(GOST_ENGINE_ARCHIVE)))
OPENSSL_VERSION_DEFINES := -DAPUS_OPENSSL_VERSION=$(OPENSSL_VERSION:v%=%) -DAPUS_GOST_ENGINE_VERSION=$(GOST_ENGINE_VERSION:v%=%)
ifeq ($(OPENSSL_VENDORED),1)
VENDOR_OPENSSL_STAMP := $(OPENSSL_DIR)/.apus-version
VENDOR_OPENSSL_DEPS := $(OPENSSL_ARCHIVE) $(ROOT)/tools/apus/build-openssl.sh $(ROOT)/tools/apus/vendored.sh $(ROOT)/tools/apus/version.sh
else
# Match the >= 3.0 gate in configure, build-msvc.cmd and tools/lint-apus.sh.
OPENSSL_VERSION_OK := $(shell printf '\043include <openssl/opensslv.h>\n\043if OPENSSL_VERSION_NUMBER < 0x30000000L\n\043error OpenSSL 3.0 required\n\043endif\n' | $(CC) -E -x c - $(OPENSSL_CFLAGS) >/dev/null 2>&1 && echo yes)
ifneq ($(OPENSSL_VERSION_OK),yes)
$(error OpenSSL 3.0 or newer is required)
endif
endif
OPENSSL_RPATH :=
ifneq (,$(filter Darwin Linux,$(UNAME_S)))
OPENSSL_RPATH := -Wl,-rpath,$(abspath $(OPENSSL_LIBDIR))
endif
OPENSSL_LIBS := -L$(OPENSSL_LIBDIR) $(OPENSSL_RPATH) -lcrypto
CFLAGS := -std=gnu99 -O2 -Wall -Wextra
CXXFLAGS := -std=c++17 -O2 -Wall -Wextra -Werror -DWITH_OPENSSL $(OPENSSL_CFLAGS) $(OPENSSL_VERSION_DEFINES) -I$(CRYPTO_DIR) -I$(POLICY_DIR) -I$(ARGON2_DIR)
# Генерировать .d рядом с .o, подключать ниже.
DEPFLAGS := -MMD -MP
CORE_OBJ := $(BUILD)/pa_apus_crypto.o $(BUILD)/pa_apus_crypto_openssl.o
CORE_LIBS := $(OPENSSL_LIBS)
SHA2_CFLAGS := $(CFLAGS) -DHAVE_CONFIG_H -Iconfig -I$(PARSER)/src/include -I$(MD5_DIR)
CONFIG_CXXFLAGS := $(CXXFLAGS) -DHAVE_CONFIG_H -Iconfig -I$(PARSER)/src/include
# Upstream pa_os.C is not ours to keep -Werror-clean. On macOS the timer uses
# Parser3 pa_memory.h (libgc); the standalone unit build uses plain malloc/free
# via PA_DEBUG_DISABLE_GC and stub pa_fail_alloc in test_timer.C.
PA_OS_CXXFLAGS := $(filter-out -Werror,$(CONFIG_CXXFLAGS)) -Wno-missing-field-initializers -Wno-narrowing -DPA_DEBUG_DISABLE_GC

# Argon2 reference implementation, portable path only, without pthreads.
ARGON2_CFLAGS := $(CFLAGS) -DARGON2_NO_THREADS -I$(ARGON2_DIR)
ARGON2_SRC := $(wildcard $(ARGON2_DIR)/*.c)
ARGON2_OBJ := $(patsubst $(ARGON2_DIR)/%.c,$(BUILD)/argon2_%.o,$(ARGON2_SRC))

# Add new binaries here. CORE_TESTS link pa_apus_crypto with OpenSSL;
# simple C++ tests link only their own object; C tests (T39) go to C_TESTS.
CORE_TESTS := test_apus_crypto test_vectors test_legacy test_wipe
SIMPLE_CXX_TESTS := test_framework test_apus_crypto_policy test_version
ARGON2_TESTS := test_argon2
# The timer unit compiles on POSIX hosts; MinGW/MSVC use different branches.
ifneq (,$(filter Darwin Linux,$(UNAME_S)))
SIMPLE_CXX_TESTS += test_timer
endif
CXX_TESTS := $(CORE_TESTS) $(SIMPLE_CXX_TESTS) $(ARGON2_TESTS)
# test_sha2* pin both transform paths of the vendored upstream pa_sha2:
# an aliasing or word-load regression in either path shows up here.
C_TESTS := test_sha2 test_sha2_unrolled
TESTS := $(CXX_TESTS) $(C_TESTS)

# Test binaries live under $(BUILD)/bin so the source tree stays clean and each
# variant (build, build-sanitize, build-coverage) keeps its own binaries.
BIN_DIR := $(BUILD)/bin
BIN_TESTS := $(addprefix $(BIN_DIR)/,$(addsuffix $(EXEEXT),$(TESTS)))
BENCH_BIN := $(BIN_DIR)/bench_apus_crypto$(EXEEXT)
BENCH_ARGS ?=

.PHONY: all test bench bench-build check-sanitize coverage coverage-build clean

COVERAGE_DIR ?= build-coverage
COVERAGE_FLAGS ?= --coverage
SANITIZE_DIR ?= build-sanitize

all: $(BIN_TESTS)

test: $(BIN_TESTS)
	@failed=0; for test in $(TESTS); do \
		echo "... $$test"; \
		status=0; $(BIN_DIR)/$$test$(EXEEXT) || status=$$?; \
		if [ $$status -eq 77 ]; then \
			echo "SKIP: $$test"; \
		elif [ $$status -ne 0 ]; then \
			failed=1; \
		fi; \
	done; \
	if [ $$failed -ne 0 ]; then exit 1; fi

# AddressSanitizer + UndefinedBehaviorSanitizer over the standalone core and
# unit tests; the full Parser3 build is not involved.
SANITIZE_FLAGS := -fsanitize=address,undefined -fno-omit-frame-pointer -fno-sanitize-recover=all

check-sanitize:
	rm -rf $(SANITIZE_DIR)
	$(MAKE) test BUILD=$(SANITIZE_DIR) \
		CFLAGS="$(CFLAGS) $(SANITIZE_FLAGS)" \
		CXXFLAGS="$(CXXFLAGS) $(SANITIZE_FLAGS)"

coverage-build:
	$(MAKE) test BUILD=$(COVERAGE_DIR) \
		CFLAGS="$(CFLAGS) -O0 -g $(COVERAGE_FLAGS)" \
		CXXFLAGS="$(CXXFLAGS) -O0 -g $(COVERAGE_FLAGS)"

coverage:
	../tools/apus/coverage.sh unit

bench-build: $(BENCH_BIN)

bench: bench-build
	$(BENCH_BIN) $(BENCH_ARGS)

$(BUILD):
	mkdir -p $(BUILD)

ifeq ($(OPENSSL_VENDORED),1)
$(VENDOR_OPENSSL_STAMP): $(VENDOR_OPENSSL_DEPS)
	sh $(ROOT)/tools/apus/build-openssl.sh
	touch $@
endif

$(BIN_DIR): $(VENDOR_OPENSSL_STAMP)
	mkdir -p $@
	@if [ -n "$(EXEEXT)" ] && [ -d "$(OPENSSL_DIR)/bin" ]; then \
		for dll in "$(OPENSSL_DIR)"/bin/libcrypto-*.dll; do \
			[ -f "$$dll" ] || continue; \
			cp "$$dll" $@/; \
		done; \
	fi

$(addprefix $(BIN_DIR)/,$(addsuffix $(EXEEXT),$(CORE_TESTS))): $(BIN_DIR)/%$(EXEEXT): $(CORE_OBJ) $(BUILD)/%.o | $(BIN_DIR)
	$(CXX) $(CXXFLAGS) -o $@ $^ $(CORE_LIBS)

$(BENCH_BIN): $(CORE_OBJ) $(BUILD)/bench_apus_crypto.o | $(BIN_DIR)
	$(CXX) $(CXXFLAGS) -o $@ $^ $(CORE_LIBS)

$(addprefix $(BIN_DIR)/,$(addsuffix $(EXEEXT),$(SIMPLE_CXX_TESTS))): $(BIN_DIR)/%$(EXEEXT): $(BUILD)/%.o | $(BIN_DIR)
	$(CXX) $(CXXFLAGS) -o $@ $^

$(addprefix $(BIN_DIR)/,$(addsuffix $(EXEEXT),$(ARGON2_TESTS))): $(BIN_DIR)/%$(EXEEXT): $(BUILD)/%.o $(ARGON2_OBJ) | $(BIN_DIR)
	$(CXX) $(CXXFLAGS) -o $@ $^

$(addprefix $(BIN_DIR)/,$(addsuffix $(EXEEXT),$(C_TESTS))): $(BIN_DIR)/%$(EXEEXT): $(BUILD)/%.o | $(BIN_DIR)
	$(CC) $(CFLAGS) -o $@ $^

$(BIN_DIR)/test_sha2$(EXEEXT): $(BUILD)/pa_sha2.o
$(BIN_DIR)/test_sha2_unrolled$(EXEEXT): $(BUILD)/pa_sha2_uni.o
$(BIN_DIR)/test_timer$(EXEEXT): $(BUILD)/pa_os.o

$(BUILD)/pa_sha2.o: $(MD5_DIR)/pa_sha2.c | $(BUILD)
	$(CC) $(DEPFLAGS) $(SHA2_CFLAGS) -c -o $@ $<

$(BUILD)/pa_sha2_uni.o: $(MD5_DIR)/pa_sha2.c | $(BUILD)
	$(CC) $(DEPFLAGS) $(SHA2_CFLAGS) -DSHA2_UNROLL_TRANSFORM -c -o $@ $<

$(BUILD)/test_sha2.o: test_sha2.c | $(BUILD)
	$(CC) $(DEPFLAGS) $(SHA2_CFLAGS) -c -o $@ $<

$(BUILD)/test_sha2_unrolled.o: test_sha2.c | $(BUILD)
	$(CC) $(DEPFLAGS) $(SHA2_CFLAGS) -c -o $@ $<

$(BUILD)/pa_os.o: $(PARSER)/src/main/pa_os.C | $(BUILD)
	$(CXX) $(DEPFLAGS) $(PA_OS_CXXFLAGS) -c -o $@ $<

$(BUILD)/test_timer.o: test_timer.C | $(BUILD)
	$(CXX) $(DEPFLAGS) $(CONFIG_CXXFLAGS) -DPA_DEBUG_DISABLE_GC -c -o $@ $<

$(BUILD)/test_version.o: test_version.C $(VENDOR_OPENSSL_STAMP) | $(BUILD)
	$(CXX) $(DEPFLAGS) $(CXXFLAGS) -I$(PARSER)/src/include -c -o $@ $<

$(BUILD)/argon2_%.o: $(ARGON2_DIR)/%.c | $(BUILD)
	$(CC) $(DEPFLAGS) $(ARGON2_CFLAGS) -c -o $@ $<

$(BUILD)/pa_apus_crypto.o: $(CRYPTO_DIR)/pa_apus_crypto.C $(VENDOR_OPENSSL_STAMP) | $(BUILD)
	$(CXX) $(DEPFLAGS) $(CXXFLAGS) -c -o $@ $(CRYPTO_DIR)/pa_apus_crypto.C

$(BUILD)/pa_apus_crypto_openssl.o: $(CRYPTO_DIR)/pa_apus_crypto_openssl.C $(VENDOR_OPENSSL_STAMP) | $(BUILD)
	$(CXX) $(DEPFLAGS) $(CXXFLAGS) -c -o $@ $(CRYPTO_DIR)/pa_apus_crypto_openssl.C

$(BUILD)/%.o: %.C $(VENDOR_OPENSSL_STAMP) | $(BUILD)
	$(CXX) $(DEPFLAGS) $(CXXFLAGS) -c -o $@ $<

$(BUILD)/%.o: %.c $(VENDOR_OPENSSL_STAMP) | $(BUILD)
	$(CC) $(DEPFLAGS) $(CFLAGS) -c -o $@ $<

-include $(wildcard $(BUILD)/*.d)

# $(TESTS) clears bare test binaries left by builds before #73.
clean:
	rm -rf $(BUILD) build build-openssl $(SANITIZE_DIR) build-bench-openssl $(COVERAGE_DIR) $(TESTS)
