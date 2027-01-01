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
CXXFLAGS := -std=c++17 -O2 -Wall -Wextra -Werror $(OPENSSL_CFLAGS) $(OPENSSL_VERSION_DEFINES) -I$(CRYPTO_DIR) -I$(POLICY_DIR)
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

STRING_CORE_INCLUDES := -I$(PARSER)/src/main -I$(PARSER)/src/types -I$(PARSER)/src/classes -I$(PARSER)/src/sql -I$(PARSER)/src/lib/punycode -I$(PARSER)/src/lib/cord/include
# vptr-санитайзер отключён: VRegex из pa_string.C не входит в цель, а RTTI
# для него в этом линке недоступен. STL-контейнеры и std::thread в стенде
# используют обычные new/delete; на Linux/MinGW их закрывает pa_memory.h,
# поэтому туда добавляется string_core_alloc.C с заменой глобального allocator
# (на macOS/MSVC pa_memory.h ловушку уже отключает).
STRING_CORE_CXXFLAGS := $(filter-out -Werror,$(CXXFLAGS)) -DHAVE_CONFIG_H -Iconfig -I$(PARSER)/src/include $(STRING_CORE_INCLUDES) -DPA_DEBUG_DISABLE_GC -Wno-deprecated-declarations -Wno-unused-parameter -ffunction-sections -fdata-sections -fno-sanitize=vptr
STRING_CORE_CFLAGS := $(CFLAGS) -DHAVE_CONFIG_H -Iconfig -I$(PARSER)/src/include $(STRING_CORE_INCLUDES) -DPA_DEBUG_DISABLE_GC -ffunction-sections -fdata-sections
STRING_CORE_LDFLAGS :=
ifeq ($(UNAME_S),Darwin)
STRING_CORE_LDFLAGS += -Wl,-dead_strip -pthread
else
STRING_CORE_LDFLAGS += -Wl,--gc-sections -pthread
endif
STRING_CORE_CXXFLAGS += -pthread
# MinGW: без MS-раскладки битовых полей sizeof(Languages)==sizeof(CORD), а
# WIN32 включает те же ветки путей, что в полной Windows-сборке.
ifneq (,$(findstring mingw,$(TARGET_TRIPLET)))
STRING_CORE_CXXFLAGS += -mno-ms-bitfields -DWIN32
endif
STRING_CORE_CXX_NAMES := pa_string pa_charset pa_charsets untaint pa_exception pa_common pa_int pa_base64 pa_threads pa_dictionary
STRING_CORE_OBJS := $(addprefix $(BUILD)/,$(addsuffix .o,$(STRING_CORE_CXX_NAMES))) \
	$(BUILD)/cordbscs.o $(BUILD)/cordxtra.o \
	$(BUILD)/pa_pcre_chartables.o $(BUILD)/pa_pcre_valid_utf8.o \
	$(BUILD)/pa_convert_utf.o
ifneq ($(UNAME_S),Darwin)
STRING_CORE_OBJS += $(BUILD)/string_core_alloc.o
# Инлайновая ловушка operator new из pa_memory.h иначе подставляется в тест
# до линковки и не даёт замене из string_core_alloc.o перехватить вызовы.
STRING_CORE_TEST_FLAGS := -fno-inline
else
STRING_CORE_TEST_FLAGS :=
endif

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
SIMPLE_CXX_TESTS := test_framework test_apus_crypto_policy test_version test_version_lto
# The timer unit compiles on POSIX hosts; MinGW/MSVC use different branches.
ifneq (,$(filter Darwin Linux,$(UNAME_S)))
SIMPLE_CXX_TESTS += test_timer
endif
# Стенд строкового ядра линкует настоящие строковые, charset-, CORD- и untaint-
# исходники Parser3 с выключенным GC и минимальным набором заглушек.
STRING_CORE_TESTS := test_apus_string_core
CXX_TESTS := $(CORE_TESTS) $(SIMPLE_CXX_TESTS) $(STRING_CORE_TESTS)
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

.PHONY: all test bench bench-build check-sanitize check-tsan coverage coverage-build clean

COVERAGE_DIR ?= build-coverage
COVERAGE_FLAGS ?= --coverage
SANITIZE_DIR ?= build-sanitize
TSAN_DIR ?= build-tsan
TSAN_FLAGS ?= -fsanitize=thread -fno-omit-frame-pointer -g -O1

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

# ThreadSanitizer — локальная проверка кэшей и конкурентности, не CI-гейт.
check-tsan:
	rm -rf $(TSAN_DIR)
	$(MAKE) test BUILD=$(TSAN_DIR) \
		CFLAGS="$(CFLAGS) $(TSAN_FLAGS)" \
		CXXFLAGS="$(CXXFLAGS) $(TSAN_FLAGS)"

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

$(BIN_DIR)/test_apus_string_core$(EXEEXT): $(BUILD)/test_apus_string_core.o $(BUILD)/string_core_support.o $(STRING_CORE_OBJS) | $(BIN_DIR)
	$(CXX) $(CXXFLAGS) $(STRING_CORE_LDFLAGS) -o $@ $(BUILD)/test_apus_string_core.o $(BUILD)/string_core_support.o $(STRING_CORE_OBJS)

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

$(BUILD)/test_apus_string_core.o: test_apus_string_core.C | $(BUILD)
	$(CXX) $(DEPFLAGS) $(STRING_CORE_CXXFLAGS) $(STRING_CORE_TEST_FLAGS) -c -o $@ $<

$(BUILD)/string_core_support.o: string_core_support.C | $(BUILD)
	$(CXX) $(DEPFLAGS) $(STRING_CORE_CXXFLAGS) -c -o $@ $<

$(addprefix $(BUILD)/,$(addsuffix .o,$(STRING_CORE_CXX_NAMES))): $(BUILD)/%.o: $(PARSER)/src/main/%.C | $(BUILD)
	$(CXX) $(DEPFLAGS) $(STRING_CORE_CXXFLAGS) -c -o $@ $<

$(BUILD)/cordbscs.o $(BUILD)/cordxtra.o: $(BUILD)/%.o: $(PARSER)/src/lib/cord/%.c | $(BUILD)
	$(CC) $(DEPFLAGS) $(STRING_CORE_CFLAGS) -c -o $@ $<

$(BUILD)/pa_pcre_chartables.o $(BUILD)/pa_pcre_valid_utf8.o: $(BUILD)/%.o: $(PARSER)/src/lib/pcre/%.c | $(BUILD)
	$(CC) $(DEPFLAGS) $(STRING_CORE_CFLAGS) -c -o $@ $<

$(BUILD)/pa_convert_utf.o: $(PARSER)/src/lib/punycode/pa_convert_utf.c | $(BUILD)
	$(CC) $(DEPFLAGS) $(STRING_CORE_CFLAGS) -c -o $@ $<

$(BUILD)/string_core_alloc.o: string_core_alloc.C | $(BUILD)
	$(CXX) $(DEPFLAGS) $(STRING_CORE_CXXFLAGS) -c -o $@ $<

$(BUILD)/test_version.o: test_version.C $(VENDOR_OPENSSL_STAMP) | $(BUILD)
	$(CXX) $(DEPFLAGS) $(CXXFLAGS) -I$(PARSER)/src/include -c -o $@ $<

$(BUILD)/test_version_lto.o: test_version_lto.C test_version.C $(VENDOR_OPENSSL_STAMP) | $(BUILD)
	$(CXX) $(DEPFLAGS) $(CXXFLAGS) -I$(PARSER)/src/include -c -o $@ $<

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
	rm -rf $(BUILD) build build-openssl $(SANITIZE_DIR) $(TSAN_DIR) build-bench-openssl $(COVERAGE_DIR) $(TESTS)
