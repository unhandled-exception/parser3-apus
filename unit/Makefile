ROOT := ..
REPO_ROOT := $(abspath $(ROOT))
PARSER := $(ROOT)/parser3

BUILD ?= build-openssl

CC ?= cc
CXX ?= c++
TARGET_TRIPLET := $(shell $(CXX) -dumpmachine 2>/dev/null)
EXEEXT := $(if $(findstring mingw,$(TARGET_TRIPLET)),.exe)

CRYPTO_DIR := $(PARSER)/src/lib/pa_apus_crypto
MD5_DIR := $(PARSER)/src/lib/md5
POLICY_DIR := $(PARSER)/src/classes

# Vendored OpenSSL is built into lib/openssl from lib_src/.
UNAME_S := $(shell uname -s 2>/dev/null || echo unknown)
OPENSSL_DIR := $(ROOT)/lib/openssl
OPENSSL_CFLAGS := -I$(OPENSSL_DIR)/include
OPENSSL_LIBDIR := $(OPENSSL_DIR)/lib
OPENSSL_ARCHIVES := $(wildcard $(ROOT)/lib_src/openssl-*.tar.gz)
GOST_ENGINE_ARCHIVES := $(wildcard $(ROOT)/lib_src/gost-engine-*.tar.gz)
ifneq ($(words $(OPENSSL_ARCHIVES)),1)
$(error expected exactly one lib_src/openssl-*.tar.gz, found: $(OPENSSL_ARCHIVES))
endif
ifneq ($(words $(GOST_ENGINE_ARCHIVES)),1)
$(error expected exactly one lib_src/gost-engine-*.tar.gz, found: $(GOST_ENGINE_ARCHIVES))
endif
OPENSSL_ARCHIVE := $(OPENSSL_ARCHIVES)
GOST_ENGINE_ARCHIVE := $(GOST_ENGINE_ARCHIVES)
OPENSSL_VERSION := $(shell ROOT="$(REPO_ROOT)" sh -c '. "$$ROOT/tools/apus/version.sh"; apus_openssl_version')
GOST_ENGINE_VERSION := $(shell ROOT="$(REPO_ROOT)" sh -c '. "$$ROOT/tools/apus/version.sh"; apus_gost_engine_version')
ifeq ($(strip $(OPENSSL_VERSION)),)
$(error cannot determine OpenSSL version from lib_src/openssl-*.tar.gz)
endif
ifeq ($(strip $(GOST_ENGINE_VERSION)),)
$(error cannot determine gost-engine version from lib_src/gost-engine-*.tar.gz)
endif
OPENSSL_VERSION_DEFINES := -DAPUS_OPENSSL_VERSION=$(OPENSSL_VERSION) -DAPUS_GOST_ENGINE_VERSION=$(GOST_ENGINE_VERSION)
VENDOR_OPENSSL_STAMP := $(OPENSSL_DIR)/.apus-version
VENDOR_OPENSSL_DEPS := $(OPENSSL_ARCHIVE) $(ROOT)/lib_src/SHA256SUMS \
	$(ROOT)/tools/apus/build-openssl.sh $(ROOT)/tools/apus/vendored.sh \
	$(ROOT)/tools/apus/version.sh $(ROOT)/tools/apus/openssl-flags.txt
OPENSSL_RPATH :=
ifneq (,$(filter Darwin Linux,$(UNAME_S)))
OPENSSL_RPATH := -Wl,-rpath,$(abspath $(OPENSSL_LIBDIR))
endif
OPENSSL_LIBS := -L$(OPENSSL_LIBDIR) $(OPENSSL_RPATH) -lcrypto
CFLAGS := -std=gnu99 -O2 -Wall -Wextra
CXXFLAGS := -std=c++17 -O2 -Wall -Wextra -Werror -DWITH_OPENSSL $(OPENSSL_CFLAGS) $(OPENSSL_VERSION_DEFINES) -I$(CRYPTO_DIR) -I$(POLICY_DIR)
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

# Add new binaries here. CORE_TESTS link pa_apus_crypto with OpenSSL;
# simple C++ tests link only their own object; C tests (T39) go to C_TESTS.
CORE_TESTS := test_apus_crypto test_vectors test_legacy test_wipe test_argon2 test_gost
# Перехват EVP_DigestFinal_ex в test_digest_wipe опирается на POSIX-линковку;
# на Windows тест пропущен с комментарием в build-msvc.cmd.
TEST_DIGEST_WIPE_LDFLAGS :=
ifneq (,$(filter Darwin Linux,$(UNAME_S)))
CORE_TESTS += test_digest_wipe
endif
ifeq ($(UNAME_S),Darwin)
TEST_DIGEST_WIPE_LDFLAGS := -Wl,-interposable
endif
SIMPLE_CXX_TESTS := test_framework test_apus_crypto_policy test_apus_utf8 test_apus_string_body test_apus_hash test_pa_hash_key test_version
# The timer unit compiles on POSIX hosts; MinGW/MSVC use different branches.
ifneq (,$(filter Darwin Linux,$(UNAME_S)))
SIMPLE_CXX_TESTS += test_timer
endif
CXX_TESTS := $(CORE_TESTS) $(SIMPLE_CXX_TESTS)
# test_sha2* pin both transform paths of the vendored upstream pa_sha2:
# an aliasing or word-load regression in either path shows up here.
C_TESTS := test_sha2 test_sha2_unrolled
TESTS := $(CXX_TESTS) $(C_TESTS)

# Test binaries live under $(BUILD)/bin so the source tree stays clean and each
# variant (build, build-sanitize, build-coverage) keeps its own binaries.
BIN_DIR := $(BUILD)/bin
BIN_TESTS := $(addprefix $(BIN_DIR)/,$(addsuffix $(EXEEXT),$(TESTS)))
BENCH_BIN := $(BIN_DIR)/bench_apus_crypto$(EXEEXT)
BENCH_HASH_BIN := $(BIN_DIR)/bench_apus_hash$(EXEEXT)
BENCH_ARGS ?=

.PHONY: all test bench bench-build bench-hash check-sanitize coverage coverage-build clean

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

$(BENCH_HASH_BIN): $(BUILD)/bench_apus_hash.o | $(BIN_DIR)
	$(CXX) $(CXXFLAGS) -o $@ $^

bench-hash: $(BENCH_HASH_BIN)
	$(BENCH_HASH_BIN) $(BENCH_ARGS)

$(BUILD):
	mkdir -p $(BUILD)

$(VENDOR_OPENSSL_STAMP): $(VENDOR_OPENSSL_DEPS)
	sh $(ROOT)/tools/apus/build-openssl.sh
	touch $@

$(BIN_DIR): $(VENDOR_OPENSSL_STAMP)
	mkdir -p $@
	@if [ -n "$(EXEEXT)" ] && [ -d "$(OPENSSL_DIR)/bin" ]; then \
		for dll in "$(OPENSSL_DIR)"/bin/libcrypto-*.dll; do \
			[ -f "$$dll" ] || continue; \
			cp "$$dll" $@/; \
		done; \
	fi

$(addprefix $(BIN_DIR)/,$(addsuffix $(EXEEXT),$(CORE_TESTS))): $(BIN_DIR)/%$(EXEEXT): $(CORE_OBJ) $(BUILD)/%.o | $(BIN_DIR)
	$(CXX) $(CXXFLAGS) $(if $(filter test_digest_wipe,$*),$(TEST_DIGEST_WIPE_LDFLAGS)) -o $@ $^ $(CORE_LIBS)

$(BENCH_BIN): $(CORE_OBJ) $(BUILD)/bench_apus_crypto.o | $(BIN_DIR)
	$(CXX) $(CXXFLAGS) -o $@ $^ $(CORE_LIBS)

$(addprefix $(BIN_DIR)/,$(addsuffix $(EXEEXT),$(SIMPLE_CXX_TESTS))): $(BIN_DIR)/%$(EXEEXT): $(BUILD)/%.o | $(BIN_DIR)
	$(CXX) $(CXXFLAGS) -o $@ $^

$(addprefix $(BIN_DIR)/,$(addsuffix $(EXEEXT),$(C_TESTS))): $(BIN_DIR)/%$(EXEEXT): $(BUILD)/%.o | $(BIN_DIR)
	$(CC) $(CFLAGS) -o $@ $^

$(BIN_DIR)/test_sha2$(EXEEXT): $(BUILD)/pa_sha2.o
$(BIN_DIR)/test_sha2_unrolled$(EXEEXT): $(BUILD)/pa_sha2_uni.o
$(BIN_DIR)/test_timer$(EXEEXT): $(BUILD)/pa_os.o
$(BIN_DIR)/test_pa_hash_key$(EXEEXT): $(BUILD)/pa_hash_key.o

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

$(BUILD)/test_apus_utf8.o: test_apus_utf8.C | $(BUILD)
	$(CXX) $(DEPFLAGS) $(CXXFLAGS) -I$(PARSER)/src/include -c -o $@ $<

$(BUILD)/test_apus_string_body.o: test_apus_string_body.C | $(BUILD)
	$(CXX) $(DEPFLAGS) $(CONFIG_CXXFLAGS) -c -o $@ $<

HASH_TEST_FLAGS := -DPA_DEBUG_DISABLE_GC -Wno-missing-field-initializers
ifneq ($(UNAME_S),Darwin)
HASH_TEST_FLAGS += -DPA_CHECK_REGULAR_ALLOC_UNAVAILABLE
endif

$(BUILD)/test_apus_hash.o: test_apus_hash.C | $(BUILD)
	$(CXX) $(DEPFLAGS) $(CONFIG_CXXFLAGS) $(HASH_TEST_FLAGS) -c -o $@ $<

$(BUILD)/pa_hash_key.o: $(PARSER)/src/main/pa_hash_key.C | $(BUILD)
	$(CXX) $(DEPFLAGS) $(CONFIG_CXXFLAGS) $(HASH_TEST_FLAGS) -c -o $@ $<

$(BUILD)/test_pa_hash_key.o: test_pa_hash_key.C | $(BUILD)
	$(CXX) $(DEPFLAGS) $(CONFIG_CXXFLAGS) $(HASH_TEST_FLAGS) -c -o $@ $<

$(BUILD)/bench_apus_hash.o: bench_apus_hash.C | $(BUILD)
	$(CXX) $(DEPFLAGS) $(CONFIG_CXXFLAGS) $(HASH_TEST_FLAGS) -c -o $@ $<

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
