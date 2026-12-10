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
TEST_OBJ := $(BUILD)/test_apus_crypto.o
VECTOR_OBJ := $(BUILD)/test_vectors.o

.PHONY: all test check-sanitize clean

all: test_apus_crypto test_vectors

test: test_apus_crypto test_vectors
	./test_apus_crypto
	./test_vectors

# AddressSanitizer + UndefinedBehaviorSanitizer over the standalone core and
# unit tests; the full Parser3 build is not involved.
SANITIZE_FLAGS := -fsanitize=address,undefined -fno-omit-frame-pointer

check-sanitize:
	$(MAKE) clean
	$(MAKE) test BUILD=build-sanitize \
		CXXFLAGS="$(CXXFLAGS) $(SANITIZE_FLAGS)"

test_apus_crypto: $(CIFRA_OBJ) $(CORE_OBJ) $(TEST_OBJ)
	$(CXX) $(CXXFLAGS) -o $@ $^

test_vectors: $(CIFRA_OBJ) $(CORE_OBJ) $(VECTOR_OBJ)
	$(CXX) $(CXXFLAGS) -o $@ $^

$(BUILD):
	mkdir -p $(BUILD)

$(BUILD)/cifra_%.o: $(CIFRA_DIR)/%.c | $(BUILD)
	$(CC) $(CFLAGS) -c -o $@ $<

$(BUILD)/pa_apus_crypto.o: $(CRYPTO_DIR)/pa_apus_crypto.C | $(BUILD)
	$(CXX) $(CXXFLAGS) -c -o $@ $(CRYPTO_DIR)/pa_apus_crypto.C

$(BUILD)/test_apus_crypto.o: test_apus_crypto.C | $(BUILD)
	$(CXX) $(CXXFLAGS) -c -o $@ test_apus_crypto.C

$(BUILD)/test_vectors.o: test_vectors.C vectors.h | $(BUILD)
	$(CXX) $(CXXFLAGS) -c -o $@ test_vectors.C

clean:
	rm -rf $(BUILD) build-sanitize test_apus_crypto test_vectors
