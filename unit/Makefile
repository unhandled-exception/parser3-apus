ROOT := ..
PARSER := $(ROOT)/parser3
BUILD ?= build

CC ?= cc
CXX ?= c++

CIFRA_DIR := $(PARSER)/src/lib/cifra
CRYPTO_DIR := $(PARSER)/src/lib/pa_apus_crypto

# -Werror applies to our C++ sources only; vendored cifra keeps its own C flags.
CFLAGS := -std=gnu99 -O2 -Wall -Wextra -I$(CIFRA_DIR)
CXXFLAGS := -std=c++03 -O2 -Wall -Wextra -Werror -I$(CIFRA_DIR) -I$(CRYPTO_DIR)

CIFRA_SRC := $(wildcard $(CIFRA_DIR)/*.c)
CIFRA_OBJ := $(patsubst $(CIFRA_DIR)/%.c,$(BUILD)/cifra_%.o,$(CIFRA_SRC))
CORE_OBJ := $(BUILD)/pa_apus_crypto.o

# Add new binaries here. CORE_TESTS link cifra + pa_apus_crypto.
CORE_TESTS := test_apus_crypto test_vectors
CXX_TESTS := $(CORE_TESTS)
C_TESTS :=
TESTS := $(CXX_TESTS) $(C_TESTS)

.PHONY: all test check-sanitize clean

all: $(TESTS)

test: $(TESTS)
	@set -e; for test in $(TESTS); do \
		echo "... $$test"; \
		./$$test; \
	done

# AddressSanitizer + UndefinedBehaviorSanitizer over the standalone core and
# unit tests; the full Parser3 build is not involved.
SANITIZE_FLAGS := -fsanitize=address,undefined -fno-omit-frame-pointer

check-sanitize:
	$(MAKE) clean
	$(MAKE) test BUILD=build-sanitize \
		CFLAGS="$(CFLAGS) $(SANITIZE_FLAGS)" \
		CXXFLAGS="$(CXXFLAGS) $(SANITIZE_FLAGS)"

$(BUILD):
	mkdir -p $(BUILD)

$(CORE_TESTS): %: $(CIFRA_OBJ) $(CORE_OBJ) $(BUILD)/%.o
	$(CXX) $(CXXFLAGS) -o $@ $^

$(C_TESTS): %: $(BUILD)/%.o
	$(CC) $(CFLAGS) -o $@ $^

$(BUILD)/cifra_%.o: $(CIFRA_DIR)/%.c | $(BUILD)
	$(CC) $(CFLAGS) -c -o $@ $<

$(BUILD)/pa_apus_crypto.o: $(CRYPTO_DIR)/pa_apus_crypto.C | $(BUILD)
	$(CXX) $(CXXFLAGS) -c -o $@ $(CRYPTO_DIR)/pa_apus_crypto.C

$(BUILD)/%.o: %.C | $(BUILD)
	$(CXX) $(CXXFLAGS) -c -o $@ $<

$(BUILD)/%.o: %.c | $(BUILD)
	$(CC) $(CFLAGS) -c -o $@ $<

$(BUILD)/test_vectors.o: test_vectors.C vectors.h | $(BUILD)
	$(CXX) $(CXXFLAGS) -c -o $@ test_vectors.C

clean:
	rm -rf $(BUILD) build-sanitize $(TESTS)
