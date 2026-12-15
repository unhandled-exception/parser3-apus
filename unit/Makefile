ROOT := ..
PARSER := $(ROOT)/parser3

OPENSSL ?=
ifeq ($(WITH_OPENSSL),1)
OPENSSL := 1
endif
ifeq ($(OPENSSL),1)
BUILD ?= build-openssl
else
BUILD ?= build
endif

CC ?= cc
CXX ?= c++
TARGET_TRIPLET := $(shell $(CXX) -dumpmachine 2>/dev/null)
EXEEXT := $(if $(findstring mingw,$(TARGET_TRIPLET)),.exe)

CIFRA_DIR := $(PARSER)/src/lib/cifra
CRYPTO_DIR := $(PARSER)/src/lib/pa_apus_crypto
MD5_DIR := $(PARSER)/src/lib/md5
POLICY_DIR := $(PARSER)/src/classes
ARGON2_DIR := $(PARSER)/src/lib/argon2

# OPENSSL=1 selects the system OpenSSL >= 3.0 crypto backend and excludes cifra.
# -Werror applies to our C++ sources only; vendored cifra keeps its own C flags.
ifeq ($(OPENSSL),1)
# OPENSSL_DIR holds include/ and lib/; OPENSSL_LIBDIR overrides lib/.
ifneq ($(strip $(OPENSSL_DIR)),)
OPENSSL_CFLAGS := -I$(OPENSSL_DIR)/include
OPENSSL_LIBDIR ?= $(OPENSSL_DIR)/lib
else
OPENSSL_CFLAGS := $(shell pkg-config --cflags openssl 2>/dev/null)
endif
ifneq ($(strip $(OPENSSL_LIBDIR)),)
OPENSSL_LIBS := -L$(OPENSSL_LIBDIR) -lcrypto
else
OPENSSL_LIBS := $(shell pkg-config --libs-only-L openssl 2>/dev/null) -lcrypto
endif
# Match the >= 3.0 gate in configure, build-msvc.cmd and tools/lint-apus.sh.
OPENSSL_VERSION_OK := $(shell printf '\043include <openssl/opensslv.h>\n\043if OPENSSL_VERSION_NUMBER < 0x30000000L\n\043error OpenSSL 3.0 required\n\043endif\n' | $(CC) -E -x c - $(OPENSSL_CFLAGS) >/dev/null 2>&1 && echo yes)
ifneq ($(OPENSSL_VERSION_OK),yes)
$(error OpenSSL 3.0 or newer is required for OPENSSL=1)
endif
CFLAGS := -std=gnu99 -O2 -Wall -Wextra
CXXFLAGS := -std=c++03 -O2 -Wall -Wextra -Werror -DWITH_OPENSSL $(OPENSSL_CFLAGS) -I$(CRYPTO_DIR) -I$(POLICY_DIR) -I$(ARGON2_DIR)
CIFRA_OBJ :=
CIFRA_TESTS :=
CORE_OBJ := $(BUILD)/pa_apus_crypto.o $(BUILD)/pa_apus_crypto_openssl.o
CORE_LIBS := $(OPENSSL_LIBS)
else
CFLAGS := -std=gnu99 -O2 -Wall -Wextra -I$(CIFRA_DIR)
CXXFLAGS := -std=c++03 -O2 -Wall -Wextra -Werror -I$(CIFRA_DIR) -I$(CRYPTO_DIR) -I$(POLICY_DIR) -I$(ARGON2_DIR)
CIFRA_OBJ := $(patsubst $(CIFRA_DIR)/%.c,$(BUILD)/cifra_%.o,$(wildcard $(CIFRA_DIR)/*.c))
CIFRA_TESTS := test_cifra_primitives
CORE_OBJ := $(BUILD)/pa_apus_crypto.o $(BUILD)/pa_apus_crypto_cifra.o
CORE_LIBS :=
endif
SHA2_CFLAGS := $(CFLAGS) -DHAVE_CONFIG_H -Iconfig -I$(PARSER)/src/include -I$(MD5_DIR)
CONFIG_CXXFLAGS := $(CXXFLAGS) -DHAVE_CONFIG_H -Iconfig -I$(PARSER)/src/include
# Upstream pa_os.C is not ours to keep -Werror-clean.
PA_OS_CXXFLAGS := $(filter-out -Werror,$(CONFIG_CXXFLAGS)) -Wno-missing-field-initializers

# Argon2 reference implementation, portable path only, without pthreads.
ARGON2_CFLAGS := $(CFLAGS) -DARGON2_NO_THREADS -I$(ARGON2_DIR)
ARGON2_SRC := $(wildcard $(ARGON2_DIR)/*.c)
ARGON2_OBJ := $(patsubst $(ARGON2_DIR)/%.c,$(BUILD)/argon2_%.o,$(ARGON2_SRC))

# Add new binaries here. CORE_TESTS link pa_apus_crypto with its selected
# backend (cifra or OpenSSL); simple C++ tests link only their own object;
# C tests (T39) go to C_TESTS.
CORE_TESTS := test_apus_crypto test_vectors test_legacy $(CIFRA_TESTS)
SIMPLE_CXX_TESTS := test_framework test_apus_crypto_policy test_wipe test_version
ARGON2_TESTS := test_argon2
UNAME_S := $(shell uname -s 2>/dev/null || echo unknown)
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
CORE_BINARIES := $(addprefix $(BIN_DIR)/,$(addsuffix $(EXEEXT),$(CORE_TESTS)))
BENCH_BIN := $(BIN_DIR)/bench_apus_crypto$(EXEEXT)
BENCH_ARGS ?=

ifeq ($(OPENSSL),1)
OPENSSL_CHECK := check-no-cifra
else
OPENSSL_CHECK :=
endif

.PHONY: all test bench bench-build check-sanitize check-no-cifra coverage coverage-build clean

COVERAGE_DIR ?= build-coverage
COVERAGE_FLAGS ?= --coverage

all: $(BIN_TESTS)

test: $(BIN_TESTS) $(OPENSSL_CHECK)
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
SANITIZE_FLAGS := -fsanitize=address,undefined -fno-omit-frame-pointer

check-sanitize:
	$(MAKE) clean
	$(MAKE) test BUILD=build-sanitize \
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

$(BIN_DIR):
	mkdir -p $@

$(addprefix $(BIN_DIR)/,$(addsuffix $(EXEEXT),$(CORE_TESTS))): $(BIN_DIR)/%$(EXEEXT): $(CIFRA_OBJ) $(CORE_OBJ) $(BUILD)/%.o | $(BIN_DIR)
	$(CXX) $(CXXFLAGS) -o $@ $^ $(CORE_LIBS)

$(BENCH_BIN): $(CIFRA_OBJ) $(CORE_OBJ) $(BUILD)/bench_apus_crypto.o | $(BIN_DIR)
	$(CXX) $(CXXFLAGS) -o $@ $^ $(CORE_LIBS)

check-no-cifra: $(CORE_BINARIES)
	@if ! command -v nm >/dev/null 2>&1; then \
		echo "check-no-cifra: nm is required for OPENSSL=1" >&2; \
		exit 1; \
	fi
	@if ! nm $(CORE_BINARIES) > $(BUILD)/nm.txt 2>&1; then \
		cat $(BUILD)/nm.txt >&2; \
		rm -f $(BUILD)/nm.txt; \
		exit 1; \
	fi
	@if grep -q -i -E '[[:space:]]_*(cf_|.*cifra)' $(BUILD)/nm.txt; then \
		echo "check-no-cifra: cifra symbols found in OpenSSL unit binaries" >&2; \
		rm -f $(BUILD)/nm.txt; \
		exit 1; \
	fi
	@rm -f $(BUILD)/nm.txt
	@echo "check-no-cifra: no cifra symbols in OpenSSL unit binaries"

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
	$(CC) $(SHA2_CFLAGS) -c -o $@ $<

$(BUILD)/pa_sha2_uni.o: $(MD5_DIR)/pa_sha2.c | $(BUILD)
	$(CC) $(SHA2_CFLAGS) -DSHA2_UNROLL_TRANSFORM -c -o $@ $<

$(BUILD)/test_sha2.o: test_sha2.c $(PARSER)/src/lib/md5/pa_sha2.h | $(BUILD)
	$(CC) $(SHA2_CFLAGS) -c -o $@ $<

$(BUILD)/test_sha2_unrolled.o: test_sha2.c $(PARSER)/src/lib/md5/pa_sha2.h | $(BUILD)
	$(CC) $(SHA2_CFLAGS) -c -o $@ $<

$(BUILD)/pa_os.o: $(PARSER)/src/main/pa_os.C | $(BUILD)
	$(CXX) $(PA_OS_CXXFLAGS) -c -o $@ $<

$(BUILD)/test_timer.o: test_timer.C test.h $(PARSER)/src/include/pa_os.h | $(BUILD)
	$(CXX) $(CXXFLAGS) -I$(PARSER)/src/include -c -o $@ $<

$(BUILD)/test_apus_crypto_policy.o: test_apus_crypto_policy.C test.h $(POLICY_DIR)/apus_crypto_policy.h | $(BUILD)
	$(CXX) $(CXXFLAGS) -c -o $@ $<

$(BUILD)/test_argon2.o: test_argon2.C test.h $(ARGON2_DIR)/argon2.h $(POLICY_DIR)/apus_crypto_policy.h | $(BUILD)
	$(CXX) $(CXXFLAGS) -c -o $@ $<

$(BUILD)/test_wipe.o: test_wipe.C test.h $(CRYPTO_DIR)/pa_apus_crypto.h | $(BUILD)
	$(CXX) $(CXXFLAGS) -c -o $@ $<

$(BUILD)/test_version.o: test_version.C test.h $(PARSER)/src/include/pa_version.h | $(BUILD)
	$(CXX) $(CXXFLAGS) -I$(PARSER)/src/include -c -o $@ $<

$(BUILD)/cifra_%.o: $(CIFRA_DIR)/%.c | $(BUILD)
	$(CC) $(CFLAGS) -c -o $@ $<

$(BUILD)/argon2_%.o: $(ARGON2_DIR)/%.c | $(BUILD)
	$(CC) $(ARGON2_CFLAGS) -c -o $@ $<

$(BUILD)/pa_apus_crypto.o: $(CRYPTO_DIR)/pa_apus_crypto.C $(CRYPTO_DIR)/pa_apus_crypto_backend.h | $(BUILD)
	$(CXX) $(CXXFLAGS) -c -o $@ $(CRYPTO_DIR)/pa_apus_crypto.C

$(BUILD)/pa_apus_crypto_cifra.o: $(CRYPTO_DIR)/pa_apus_crypto_cifra.C $(CRYPTO_DIR)/pa_apus_crypto_backend.h $(CRYPTO_DIR)/pa_apus_crypto.h | $(BUILD)
	$(CXX) $(CXXFLAGS) -c -o $@ $(CRYPTO_DIR)/pa_apus_crypto_cifra.C

$(BUILD)/pa_apus_crypto_openssl.o: $(CRYPTO_DIR)/pa_apus_crypto_openssl.C $(CRYPTO_DIR)/pa_apus_crypto_backend.h $(CRYPTO_DIR)/pa_apus_crypto.h | $(BUILD)
	$(CXX) $(CXXFLAGS) -c -o $@ $(CRYPTO_DIR)/pa_apus_crypto_openssl.C

$(BUILD)/bench_apus_crypto.o: bench_apus_crypto.C $(CRYPTO_DIR)/pa_apus_crypto.h | $(BUILD)
	$(CXX) $(CXXFLAGS) -c -o $@ bench_apus_crypto.C

$(BUILD)/%.o: %.C | $(BUILD)
	$(CXX) $(CXXFLAGS) -c -o $@ $<

$(BUILD)/%.o: %.c | $(BUILD)
	$(CC) $(CFLAGS) -c -o $@ $<

$(BUILD)/test_vectors.o: test_vectors.C vectors.h | $(BUILD)
	$(CXX) $(CXXFLAGS) -c -o $@ test_vectors.C

# $(TESTS) clears bare test binaries left by builds before #73.
clean:
	rm -rf $(BUILD) build build-openssl build-sanitize build-bench-cifra build-bench-openssl $(COVERAGE_DIR) $(TESTS)
