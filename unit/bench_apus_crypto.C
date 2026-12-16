/** @file
	Reproducible benchmark of the public pa_apus_crypto API.

	Measures seal/open (GCM and CBC) and legacy cbc-no-iv encrypt/decrypt.
	Not part of the unit test gate: run with `make -C unit bench`.
*/

#include "pa_apus_crypto.h"

#include <cerrno>
#include <cstddef>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <ctime>

#include <algorithm>
#include <array>
#include <string>
#include <vector>

#include <openssl/crypto.h>
#include <openssl/opensslv.h>

#if defined(__APPLE__)
#include <sys/sysctl.h>
#endif

using namespace pa_apus_crypto;

namespace {

constexpr std::array<std::size_t, 10> DEFAULT_SIZES = {
	0, 1, 15, 16, 17, 63, 64, 1024, 16384, 1048576
};
constexpr unsigned long DEFAULT_REPEATS = 3;
constexpr unsigned long DEFAULT_WARMUP = 1;
constexpr double TARGET_SAMPLE_SECONDS = 0.005;
constexpr unsigned long MAX_AUTO_ITERATIONS = 1000000;

static volatile unsigned long g_sink = 0;

struct Options {
	std::vector<std::size_t> sizes;
	unsigned long iterations = 0; // 0 means auto
	unsigned long repeats = DEFAULT_REPEATS;
	unsigned long warmup = DEFAULT_WARMUP;
};

struct BenchCase {
	std::size_t size;
	const unsigned char *plaintext;
	const unsigned char *secret;
	std::size_t secret_len;
	const unsigned char *raw_key;
	std::size_t raw_key_len;
	const std::string *envelope;
	const std::string *ciphertext;
};

static void die(const char *message) {
	fprintf(stderr, "bench: %s\n", message);
	exit(2);
}

static void usage(const char *program) {
	printf("Usage: %s [options]\n", program);
	printf("Options:\n");
	printf("  --sizes LIST       comma-separated payload sizes in bytes\n");
	printf("                     (default: 0,1,15,16,17,63,64,1024,16384,1048576)\n");
	printf("  --iterations N|auto operations per timed sample (default: auto)\n");
	printf("  --repeats N        timed samples per row, median reported (default: 3)\n");
	printf("  --warmup N         warmup samples per row (default: 1)\n");
	printf("  --help             show this help\n");
}

static bool parse_size_list(const char *text, std::vector<std::size_t> &result) {
	if(!text || !*text)
		return false;
	std::vector<std::size_t> sizes;
	const char *p = text;
	for(;;) {
		const char *comma = strchr(p, ',');
		std::size_t len = comma ? static_cast<std::size_t>(comma - p) : strlen(p);
		while(len > 0 && (*p == ' ' || *p == '\t')) {
			p++;
			len--;
		}
		while(len > 0 && (p[len - 1] == ' ' || p[len - 1] == '\t'))
			len--;
		if(len == 0 || len >= 64)
			return false;
		char token[64];
		memcpy(token, p, len);
		token[len] = '\0';
		if(token[0] == '-')
			return false;
		errno = 0;
		char *end = nullptr;
		unsigned long value = strtoul(token, &end, 10);
		if(errno != 0 || end == token || *end != '\0')
			return false;
		sizes.push_back(static_cast<std::size_t>(value));
		if(!comma)
			break;
		p = comma + 1;
	}
	if(sizes.empty())
		return false;
	result.swap(sizes);
	return true;
}

static bool parse_unsigned(const char *text, unsigned long &result, bool allow_zero) {
	if(!text || !*text || text[0] == '-')
		return false;
	errno = 0;
	char *end = nullptr;
	unsigned long value = strtoul(text, &end, 10);
	if(errno != 0 || end == text || *end != '\0')
		return false;
	if(!allow_zero && value == 0)
		return false;
	result = value;
	return true;
}

static Options default_options() {
	Options options;
	options.sizes.assign(DEFAULT_SIZES.begin(), DEFAULT_SIZES.end());
	return options;
}

static bool take_value(int argc, char **argv, int &index,
		const char *name, const char *&value) {
	const char *arg = argv[index];
	std::size_t len = strlen(name);
	if(strncmp(arg, name, len) != 0)
		return false;
	if(arg[len] == '=') {
		value = arg + len + 1;
		return true;
	}
	if(arg[len] != '\0')
		return false;
	if(index + 1 >= argc) {
		fprintf(stderr, "bench: %s requires a value\n", name);
		exit(2);
	}
	value = argv[++index];
	return true;
}

static void parse_args(int argc, char **argv, Options &options) {
	for(int i = 1; i < argc; i++) {
		const char *arg = argv[i];
		const char *value = nullptr;
		if(strcmp(arg, "--help") == 0 || strcmp(arg, "-h") == 0) {
			usage(argv[0]);
			exit(0);
		} else if(take_value(argc, argv, i, "--sizes", value)) {
			if(!parse_size_list(value, options.sizes))
				die("invalid --sizes value");
		} else if(take_value(argc, argv, i, "--iterations", value)) {
			if(strcmp(value, "auto") == 0) {
				options.iterations = 0;
			} else if(!parse_unsigned(value, options.iterations, false)) {
				die("--iterations must be a positive integer or auto");
			}
		} else if(take_value(argc, argv, i, "--repeats", value)) {
			if(!parse_unsigned(value, options.repeats, false))
				die("--repeats must be a positive integer");
		} else if(take_value(argc, argv, i, "--warmup", value)) {
			if(!parse_unsigned(value, options.warmup, true))
				die("--warmup must be a non-negative integer");
		} else {
			fprintf(stderr, "bench: unknown option: %s\n", arg);
			usage(argv[0]);
			exit(2);
		}
	}
}

static double now_seconds() {
	return (double)clock() / (double)CLOCKS_PER_SEC;
}

static std::string arch_name() {
#if defined(__x86_64__) || defined(_M_X64)
	return "x86_64";
#elif defined(__aarch64__) || defined(_M_ARM64)
	return "arm64";
#elif defined(__i386__) || defined(_M_IX86)
	return "x86";
#elif defined(__arm__) || defined(_M_ARM)
	return "arm";
#else
	return "unknown";
#endif
}

static std::string cpu_name() {
#if defined(__linux__)
	FILE *file = fopen("/proc/cpuinfo", "r");
	if(file) {
		char line[512];
		while(fgets(line, sizeof(line), file)) {
			if(strncmp(line, "model name", 10) == 0
					|| strncmp(line, "Processor", 9) == 0) {
				char *colon = strchr(line, ':');
				if(colon) {
					char *start = colon + 1;
					while(*start == ' ' || *start == '\t')
						start++;
					char *end = start + strlen(start);
					while(end > start && (end[-1] == '\n' || end[-1] == '\r'
							|| end[-1] == ' ' || end[-1] == '\t'))
						end--;
					std::string result(start, (std::size_t)(end - start));
					fclose(file);
					if(!result.empty())
						return result;
					break;
				}
			}
		}
		fclose(file);
	}
#elif defined(__APPLE__)
	char buffer[256];
	std::size_t length = sizeof(buffer);
	if(sysctlbyname("machdep.cpu.brand_string", buffer, &length, 0, 0) == 0
			&& length > 0) {
		buffer[length - 1 < sizeof(buffer) ? length - 1 : sizeof(buffer) - 1] = '\0';
		return std::string(buffer);
	}
#endif
	return arch_name();
}

static const char *compiler_name() {
#if defined(__clang__)
	return "clang " __clang_version__;
#elif defined(__GNUC__)
	return "gcc " __VERSION__;
#else
	return "unknown";
#endif
}

static std::string sizes_text(const std::vector<std::size_t> &sizes) {
	std::string result;
	char buffer[32];
	for(std::size_t i = 0; i < sizes.size(); i++) {
		if(i)
			result += ',';
		snprintf(buffer, sizeof(buffer), "%lu",
			static_cast<unsigned long>(sizes[i]));
		result += buffer;
	}
	return result;
}

static void consume(const std::string &value, unsigned long &checksum) {
	if(value.empty()) {
		checksum += 0x9e3779b9UL;
		return;
	}
	checksum += (unsigned char)value[0];
	checksum += ((unsigned long)(unsigned char)value[value.size() - 1]) << 8;
	checksum += (unsigned long)(value.size() & 0xff);
}

static Input make_input(AlgoId algo, int bits, const unsigned char *iv, std::size_t iv_len) {
	Input input;
	input.algo = algo;
	input.bits = bits;
	input.iv = iv;
	input.iv_len = iv_len;
	return input;
}

struct SealOp {
	Input input;
	explicit SealOp(const Input &value): input(value) {}
	void run(const BenchCase &bench_case, unsigned long &checksum) const {
		std::string envelope = seal(input, bench_case.plaintext, bench_case.size,
			bench_case.secret, bench_case.secret_len);
		consume(envelope, checksum);
	}
};

struct OpenOp {
	void run(const BenchCase &bench_case, unsigned long &checksum) const {
		Opened opened = open(*bench_case.envelope,
			bench_case.secret, bench_case.secret_len);
		consume(opened.plaintext, checksum);
	}
};

struct LegacyEncryptOp {
	void run(const BenchCase &bench_case, unsigned long &checksum) const {
		std::string ciphertext = cbc_no_iv_encrypt(bench_case.raw_key,
			bench_case.raw_key_len, bench_case.plaintext, bench_case.size);
		consume(ciphertext, checksum);
	}
};

struct LegacyDecryptOp {
	void run(const BenchCase &bench_case, unsigned long &checksum) const {
		std::string plaintext = cbc_no_iv_decrypt(bench_case.raw_key,
			bench_case.raw_key_len,
			(const unsigned char *)bench_case.ciphertext->data(),
			bench_case.ciphertext->size());
		consume(plaintext, checksum);
	}
};

static double median(std::vector<double> &values) {
	std::sort(values.begin(), values.end());
	std::size_t count = values.size();
	if(count % 2 == 1)
		return values[count / 2];
	return (values[count / 2 - 1] + values[count / 2]) / 2.0;
}

template <typename Op>
static void measure_row(const char *operation, int bits,
		const BenchCase &bench_case, const Op &op, const Options &options) {
	unsigned long iterations = options.iterations;
	if(iterations == 0) {
		unsigned long probe_iterations = 1;
		double elapsed = 0.0;
		for(;;) {
			unsigned long checksum = 0;
			double started = now_seconds();
			for(unsigned long i = 0; i < probe_iterations; i++)
				op.run(bench_case, checksum);
			elapsed = now_seconds() - started;
			g_sink += checksum;
			if(elapsed >= 0.0001 || probe_iterations >= MAX_AUTO_ITERATIONS)
				break;
			if(probe_iterations > MAX_AUTO_ITERATIONS / 2)
				probe_iterations = MAX_AUTO_ITERATIONS;
			else
				probe_iterations *= 2;
		}
		double per_op = elapsed / (double)probe_iterations;
		if(per_op <= 0.0)
			per_op = 1e-9;
		double count = TARGET_SAMPLE_SECONDS / per_op;
		if(count < 1.0)
			count = 1.0;
		if(count > (double)MAX_AUTO_ITERATIONS)
			count = (double)MAX_AUTO_ITERATIONS;
		iterations = (unsigned long)count;
	}

	for(unsigned long warmup = 0; warmup < options.warmup; warmup++) {
		unsigned long checksum = 0;
		for(unsigned long i = 0; i < iterations; i++)
			op.run(bench_case, checksum);
		g_sink += checksum;
	}

	std::vector<double> samples;
	samples.reserve(static_cast<std::size_t>(options.repeats));
	for(unsigned long repeat = 0; repeat < options.repeats; repeat++) {
		unsigned long checksum = 0;
		double started = now_seconds();
		for(unsigned long i = 0; i < iterations; i++)
			op.run(bench_case, checksum);
		double elapsed = now_seconds() - started;
		g_sink += checksum;
		if(elapsed <= 0.0) {
			fprintf(stderr,
				"bench: sample too short for %s at %lu bytes; increase --iterations\n",
				operation, static_cast<unsigned long>(bench_case.size));
			exit(1);
		}
		samples.push_back(elapsed * 1000000000.0 / (double)iterations);
	}

	double ns_per_op = median(samples);
	if(ns_per_op <= 0.0)
		ns_per_op = 1.0;
	double mb_per_sec = bench_case.size
		? (double)bench_case.size * 1000.0 / ns_per_op
		: 0.0;
	printf("%s,%d,%lu,%lu,%.2f,%.2f\n", operation, bits,
		static_cast<unsigned long>(bench_case.size), iterations, ns_per_op, mb_per_sec);
}

static void benchmark_case(const Options &options,
		const std::vector<unsigned char> &plaintext,
		const std::string &secret, const unsigned char *raw_key,
		const unsigned char *gcm_iv, const unsigned char *cbc_iv,
		std::size_t size, int bits) {
	const unsigned char *plain = size ? plaintext.data() : nullptr;
	BenchCase bench_case;
	bench_case.size = size;
	bench_case.plaintext = plain;
	bench_case.secret = (const unsigned char *)secret.data();
	bench_case.secret_len = secret.size();
	bench_case.raw_key = raw_key;
	bench_case.raw_key_len = static_cast<std::size_t>(bits) / 8;
	bench_case.envelope = nullptr;
	bench_case.ciphertext = nullptr;

	Input gcm_input = make_input(AlgoId::AesGcm, bits, gcm_iv, GCM_NONCE_BYTES);
	Input cbc_input = make_input(AlgoId::AesCbcHmacSha256, bits, cbc_iv, CBC_IV_BYTES);
	std::string gcm_envelope = seal(gcm_input, plain, size,
		bench_case.secret, bench_case.secret_len);
	std::string cbc_envelope = seal(cbc_input, plain, size,
		bench_case.secret, bench_case.secret_len);
	std::string legacy_ciphertext = cbc_no_iv_encrypt(raw_key,
		bench_case.raw_key_len, plain, size);

	SealOp gcm_seal(gcm_input);
	SealOp cbc_seal(cbc_input);
	OpenOp open_op;
	LegacyEncryptOp legacy_encrypt_op;
	LegacyDecryptOp legacy_decrypt_op;

	measure_row("gcm-seal", bits, bench_case, gcm_seal, options);

	bench_case.envelope = &gcm_envelope;
	measure_row("gcm-open", bits, bench_case, open_op, options);
	bench_case.envelope = nullptr;

	measure_row("cbc-seal", bits, bench_case, cbc_seal, options);

	bench_case.envelope = &cbc_envelope;
	measure_row("cbc-open", bits, bench_case, open_op, options);
	bench_case.envelope = nullptr;

	measure_row("legacy-encrypt", bits, bench_case, legacy_encrypt_op, options);

	bench_case.ciphertext = &legacy_ciphertext;
	measure_row("legacy-decrypt", bits, bench_case, legacy_decrypt_op, options);
}

} // namespace

int main(int argc, char **argv) {
	Options options = default_options();
	parse_args(argc, argv, options);

	std::size_t max_size = 0;
	for(std::size_t size : options.sizes)
		max_size = std::max(max_size, size);
	std::vector<unsigned char> plaintext(max_size ? max_size : 1);
	for(std::size_t i = 0; i < max_size; i++)
		plaintext[i] = (unsigned char)((i * 37 + 11) & 0xff);

	const char secret_text[] = "apus-benchmark-fixed-secret";
	std::string secret(secret_text, sizeof(secret_text) - 1);
	unsigned char raw_key[32];
	for(std::size_t i = 0; i < sizeof(raw_key); i++)
		raw_key[i] = (unsigned char)(0xa5 ^ (i * 17));
	unsigned char gcm_iv[GCM_NONCE_BYTES];
	for(std::size_t i = 0; i < sizeof(gcm_iv); i++)
		gcm_iv[i] = (unsigned char)(0x10 + i);
	unsigned char cbc_iv[CBC_IV_BYTES];
	for(std::size_t i = 0; i < sizeof(cbc_iv); i++)
		cbc_iv[i] = (unsigned char)(0x30 + i);

	printf("# apus crypto benchmark\n");
	printf("openssl: %s\n", OpenSSL_version(OPENSSL_VERSION));
	printf("cpu: %s\n", cpu_name().c_str());
	printf("arch: %s\n", arch_name().c_str());
	printf("compiler: %s\n", compiler_name());
	printf("sizes: %s\n", sizes_text(options.sizes).c_str());
	if(options.iterations)
		printf("iterations: %lu\n", options.iterations);
	else
		printf("iterations: auto\n");
	printf("repeats: %lu\n", options.repeats);
	printf("warmup: %lu\n", options.warmup);
	printf("---\n");
	printf("operation,key_bits,size_bytes,iterations,median_ns_per_op,mb_per_sec\n");

	for(std::size_t size : options.sizes) {
		for(int bits = 128; bits <= 256; bits += 128) {
			benchmark_case(options, plaintext, secret, raw_key,
				gcm_iv, cbc_iv, size, bits);
		}
	}
	return 0;
}
