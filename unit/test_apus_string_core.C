#include <algorithm>
#include <atomic>
#include <cctype>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <string>
#include <thread>
#include <vector>

#include "pa_common.h"
#include "pa_base64.h"
#include "pa_string.h"
#include "pa_dictionary.h"
#include "pa_exception.h"
#include "pa_file.h"
#include "pa_request_charsets.h"
#include "pa_sql_connection.h"
// Закрытые calc_* из pa_charset.h открываются только в этом тестовом TU,
// чтобы сверить расчётную длину с фактической без правки production-заголовка.
#define private public
#include "pa_charset.h"
#undef private
#include "pa_charsets.h"
#include "test.h"

#ifdef NDEBUG
#error "apus string core unit requires assertions enabled"
#endif

#if defined(__SANITIZE_ADDRESS__)
#define APUS_ASAN_BUILD 1
#elif defined(__has_feature)
#if __has_feature(address_sanitizer)
#define APUS_ASAN_BUILD 1
#endif
#endif

#ifdef APUS_ASAN_BUILD
// Автономная цель гоняет Parser3 с PA_DEBUG_DISABLE_GC, поэтому выделения
// намеренно живут до завершения процесса. LeakSanitizer сообщал бы о каждом
// таком выделении; проверки памяти ASan и UBSan остаются включены.
extern "C" int __lsan_is_turned_off() {
	return 1;
}
#endif

extern "C" int CORD_batched_fill_proc(const char* s, void* client_data);
extern "C" int CORD_fill_proc(char c, void* client_data);
extern "C" void CORD_fill_buf(CORD x, size_t i, size_t len, char* buf);

struct Cord_fill_data {
	size_t len;
	size_t count;
	char* buf;
};

#ifdef _MSC_VER
#define APUS_PARSER3_DIR "parser3"
#else
#define APUS_PARSER3_DIR "../parser3"
#endif

static std::string bytes(const String& value) {
	const char* data=value.cstr();
	return std::string(data, value.length());
}

static std::string bytes(const String::Body& value) {
	return std::string(value.cstr(), value.length());
}

static std::string bytes(const String::C& value) {
	return std::string(value.str, value.length);
}

static std::string replace_nul_with_question(std::string value) {
	for(char& ch: value)
		if(!ch)
			ch='?';
	return value;
}

static const char* const single_byte_charsets[]={
	"ISO-8859-1", "cp866", "koi8-r", "koi8-u", "windows-1250",
	"windows-1254", "windows-1257", "x-mac-cyrillic"
};

static std::string visible_langs(const String& value) {
	char* raw=value.visualize_langs();
	std::string result(raw ? raw : "");
	pa_free(raw);
	return result;
}

static std::string repeat_char(char c, size_t length) {
	return std::string(length, c);
}

static char cord_char(size_t index, void* client) {
	return (*static_cast<const std::string*>(client))[index];
}

static String make_cord_string(const std::string& input, String::Language lang) {
	if(input.empty())
		return String();
	if(input.find('\0')==std::string::npos)
		return String(String::Body(CORD_from_char_star(input.c_str())), lang);
	return String(String::Body(CORD_from_fn(cord_char, const_cast<std::string*>(&input), input.size())), lang);
}

static String make_rope_string(const std::string& input, String::Language lang) {
	if(input.size()<2)
		return make_cord_string(input, lang);
	size_t middle=input.size()/2;
	std::string left=input.substr(0, middle);
	std::string right=input.substr(middle);
	CORD rope=CORD_cat(CORD_from_char_star(left.c_str()), CORD_from_char_star(right.c_str()));
	return String(String::Body(rope), lang);
}

static std::string untainted(const std::string& input, String::Language lang,
		Request_charsets* charsets=0) {
	String source=make_cord_string(input, String::L_TAINTED);
	String::Body result=source.cstr_to_string_body_untaint(lang, 0, charsets);
	return bytes(result);
}

static const std::string malformed_utf8[]={
	std::string("\xD0", 1), std::string("\xE2\x80", 2),
	std::string("\xF0\x9F\x98", 3), std::string("\xEF\xFF\xFF", 3),
	std::string("\xC0\x80", 2), std::string("\xED\xA0\x80", 3),
	std::string("\xF8\x88\x80\x80\x80", 5), std::string("\xFC\x84\x80\x80\x80\x80", 6)
};

static void load_config_charset(Request_charsets& charsets, const char* name) {
	std::string path=std::string(APUS_PARSER3_DIR) + "/etc/parser3.charsets/" + name + ".cfg";
	String specification(path.c_str());
	pa_charsets.load_charset(charsets, String::Body(name), specification);
}

static const char* const accepted_language_names[]={
	"clean", "as-is", "optimized-as-is", "file-spec", "http-header",
	"mail-header", "uri", "sql", "js", "xml", "optimized-xml",
	"html", "optimized-html", "regex", "parser-code", "json"
};
static const size_t accepted_language_names_count=sizeof(accepted_language_names)/sizeof(accepted_language_names[0]);

static void test_language_names() {
	for(size_t i=0; i<accepted_language_names_count; i++) {
		String name(accepted_language_names[i]);
		String::Language lang=String::name2lang(name);
		CHECK(lang!=0);
		const char* back=String::lang2name(lang);
		CHECK(back!=0);
		if(back)
			CHECK_STREQ(back, accepted_language_names[i]);
	}
	try {
		String bad("no-such-language");
		String::name2lang(bad);
		CHECK(false);
	} catch(const Exception& e) {
		CHECK_STREQ(e.type(), PARSER_RUNTIME);
		CHECK_STREQ(e.comment(), "invalid taint language");
		CHECK(e.problem_source()!=0);
	}
	CHECK_EQ(String::lang2name(String::L_HTTP_COOKIE), static_cast<const char*>(0));
	CHECK_EQ(String::lang2name(static_cast<String::Language>(0))!=0, false);
}

static void test_string_core() {
	String text("  Привет, мир! Hello, world!  ");
	CHECK_EQ(text.length(), std::strlen("  Привет, мир! Hello, world!  "));
	CHECK_EQ(bytes(text.trim()), std::string("Привет, мир! Hello, world!"));
	CHECK_EQ(bytes(text.trim(String::TRIM_START)), std::string("Привет, мир! Hello, world!  "));
	CHECK_EQ(bytes(text.trim(String::TRIM_END)), std::string("  Привет, мир! Hello, world!"));
	CHECK_EQ(bytes(text.trim(String::TRIM_BOTH, " ")), std::string("Привет, мир! Hello, world!"));

	String value("a,b,,c");
	CHECK_EQ(value.pos("b"), 2u);
	CHECK_EQ(value.pos("missing"), STRING_NOT_FOUND);
	CHECK_EQ(value.pos(',', 3), 3u);
	CHECK_EQ(bytes(value.mid(1, 4)), std::string(",b,"));
	CHECK_EQ(bytes(value.mid(1, 5)), std::string(",b,,"));

	ArrayString pieces;
	value.split(pieces, 0, ",");
	CHECK_EQ(pieces.count(), 4u);
	if(pieces.count()==4) {
		CHECK_EQ(bytes(*pieces.get(0)), std::string("a"));
		CHECK_EQ(bytes(*pieces.get(1)), std::string("b"));
		CHECK_EQ(bytes(*pieces.get(2)), std::string(""));
		CHECK_EQ(bytes(*pieces.get(3)), std::string("c"));
	}

	Charset& utf8=pa_charsets.get_direct("UTF-8");
	CHECK_EQ(String("Привет").length(utf8), 6u);
	CHECK_EQ(bytes(String("привет Мир").change_case(utf8, String::CC_UPPER)), std::string("ПРИВЕТ МИР"));
	CHECK_EQ(bytes(String("ПРИВЕТ Мир").change_case(utf8, String::CC_LOWER)), std::string("привет мир"));
	CHECK_EQ(bytes(String("Привет").mid(utf8, 1, 4)), std::string("рив"));
	CHECK_EQ(bytes(String("Привет").mid(utf8, 1, 5)), std::string("риве"));
	CHECK_EQ(bytes(String("Привет").right(utf8, 2)), std::string("ет"));
	CHECK_EQ(bytes(String("Привет").right(utf8, 0)), std::string(""));

	String::Body body("0123456789");
	CHECK_EQ(body.length(), 10u);
	CHECK_EQ(bytes(body.mid(2, 4)), std::string("2345"));
	CHECK_EQ(body.pos("45"), 4u);
	CHECK_EQ(bytes(body.trim()), std::string("0123456789"));
}

static void test_body_and_cord() {
	String::Body a("hello");
	String::Body b(" world");
	String::Body joined=a;
	joined<<b;
	CHECK_EQ(bytes(joined), std::string("hello world"));
	CHECK_EQ(bytes(joined.mid(3, 5)), std::string("lo wo"));
	CHECK_EQ(joined.pos("world"), 6u);
	CHECK(joined.get_hash_code()!=0);
	uint first=joined.get_hash_code();
	CHECK_EQ(first, joined.get_hash_code());
	String::Body copy(joined);
	CHECK_EQ(copy.get_hash_code(), first);
	CHECK_EQ(copy.length(), joined.length());

	// Плоские строки с байтами, похожими на заголовки CORD, остаются данными.
	static const char flat[]={ 'x', 0x01, 'y', 0x03, 'z', 0 };
	String::Body header_bytes(String::C(flat, sizeof(flat)-1));
	CHECK_EQ(header_bytes.length(), 5u);
	CHECK_EQ(bytes(header_bytes), std::string(flat, 5));
	CHECK_EQ(header_bytes.pos("y"), 2u);
	CHECK_EQ(bytes(header_bytes.mid(1, 4)), std::string(flat+1, 4));

	CORD cat=CORD_cat(a.get_cord(), b.get_cord());
	String::Body from_cord(cat);
	CHECK_EQ(bytes(from_cord), std::string("hello world"));
	CHECK_EQ(CORD_len(cat), 11u);
	CHECK_STREQ(CORD_to_const_char_star(cat, CORD_len(cat)), "hello world");
}

static std::string base64_encode_string(const std::string& input, Base64Options options) {
	char* encoded=pa_base64_encode(input.data(), input.size(), options);
	return std::string(encoded ? encoded : "");
}

static std::string base64_decode_string(const std::string& input, Base64Options options) {
	char* result=0;
	size_t length=pa_base64_decode(input.data(), input.size(), result, options);
	return std::string(result ? result : "", length);
}

static std::string reference_base64_encode(const std::string& input, Base64Options options) {
	const char* abc=options.abc;
	std::string result;
	int groups=0;
	size_t i=0;
	for(; i+3<=input.size(); i+=3) {
		unsigned int c1=(unsigned char)input[i];
		unsigned int c2=(unsigned char)input[i+1];
		unsigned int c3=(unsigned char)input[i+2];
		result+=abc[c1 >> 2];
		result+=abc[(c2 >> 4) | ((c1 & 0x3) << 4)];
		result+=abc[((c2 & 0x0f) << 2) | (c3 >> 6)];
		result+=abc[c3 & 0x3f];
		if(++groups >= 19 && options.wrap) {
			result+='\n';
			groups=0;
		}
	}
	if(i+2==input.size()) {
		unsigned int c1=(unsigned char)input[i];
		unsigned int c2=(unsigned char)input[i+1];
		result+=abc[c1 >> 2];
		result+=abc[(c2 >> 4) | ((c1 & 0x3) << 4)];
		result+=abc[(c2 & 0x0f) << 2];
		if(options.pad)
			result+='=';
	} else if(i+1==input.size()) {
		unsigned int c1=(unsigned char)input[i];
		result+=abc[c1 >> 2];
		result+=abc[(c1 & 0x3) << 4];
		if(options.pad)
			result+="==";
	}
	return result;
}

static void check_base64_error(const std::string& input, Base64Options options, const char* expected_comment) {
	bool thrown=false;
	try {
		base64_decode_string(input, options);
	} catch(const Exception& e) {
		thrown=true;
		CHECK_STREQ(e.type(), BASE64_FORMAT);
		CHECK_STREQ(e.comment(), expected_comment);
	}
	CHECK(thrown);
}

static void test_base64_fast_paths() {
	for(size_t length=0; length<=200; length++) {
		std::string input;
		input.reserve(length);
		for(size_t i=0; i<length; i++)
			input.push_back((char)((i * 37u + 11u) & 0xffu));
		for(int mode=0; mode<5; mode++) {
			Base64Options encode_options(mode!=1 && mode!=4);
			encode_options.pad=mode!=2 && mode!=4;
			if(mode>=3)
				encode_options.set_url_safe_abc();
			std::string encoded=base64_encode_string(input, encode_options);
			CHECK_EQ(encoded, reference_base64_encode(input, encode_options));

			Base64Options decode_options;
			if(mode>=3)
				decode_options.set_url_safe_abc();
			std::string decoded=base64_decode_string(encoded, decode_options);
			CHECK_EQ(decoded, input);
		}
	}
	// Встроенный NUL: C++ API кодирует и декодирует по длине, а не по strlen.
	std::string with_nul("a\0b\0c", 5);
	std::string encoded_nul=base64_encode_string(with_nul, Base64Options(false));
	CHECK_EQ(encoded_nul, std::string("YQBiAGM="));
	CHECK_EQ(base64_decode_string(encoded_nul, Base64Options()), with_nul);

	// Результат декодирования содержит NUL и завершается нулём для текстового API.
	char* nul_result=0;
	size_t nul_length=pa_base64_decode("AA==", 4, nul_result, Base64Options());
	CHECK_EQ(nul_length, 1u);
	CHECK(nul_result!=0);
	if(nul_result) {
		CHECK_EQ(nul_result[0], '\0');
		CHECK_EQ(nul_result[1], '\0');
	}

	// Whitespace в любой позиции, включая переводы строк после групп и между '='.
	Base64Options permissive;
	std::string clean="YWJjZGVmZ2hpamtsbW5vcHFyc3R1dnd4eXo=";
	CHECK_EQ(base64_decode_string(clean, permissive), std::string("abcdefghijklmnopqrstuvwxyz"));
	CHECK_EQ(base64_decode_string(" YW\tJj\r\n", permissive), std::string("abc"));
	CHECK_EQ(base64_decode_string("YWJj\nZGVm", permissive), std::string("abcdef"));
	CHECK_EQ(base64_decode_string("YQ = =", permissive), std::string("a"));
	CHECK_EQ(base64_decode_string("YQ==\r\n", permissive), std::string("a"));
	Base64Options strict_ws;
	strict_ws.strict=true;
	CHECK_EQ(base64_decode_string("YW\nJj", strict_ws), std::string("abc"));
	CHECK_EQ(base64_decode_string("YQ=\n=", strict_ws), std::string("a"));

	// Невалидные символы в режиме non-strict пропускаются, быстрый путь продолжает работу.
	CHECK_EQ(base64_decode_string("YWJj!ZGVm", permissive), std::string("abcdef"));
	CHECK_EQ(base64_decode_string("YW!Jj", permissive), std::string("abc"));
	CHECK_EQ(base64_decode_string("YW=Fh", permissive), std::string("aaa"));

	// Недостающий padding и url-safe алфавит.
	Base64Options unpadded_strict;
	unpadded_strict.strict=true;
	unpadded_strict.pad=false;
	CHECK_EQ(base64_decode_string("YQ", unpadded_strict), std::string("a"));
	CHECK_EQ(base64_decode_string("YWE", unpadded_strict), std::string("aa"));
	Base64Options strict_padded;
	strict_padded.strict=true;
	check_base64_error("YQ", strict_padded, "Unexpected end of chars");
	check_base64_error("YWE", strict_padded, "Unexpected end of chars");
	Base64Options url_safe;
	url_safe.set_url_safe_abc();
	CHECK_EQ(base64_decode_string("-_8=", url_safe), std::string("\xFB\xFF", 2));
	CHECK_EQ(base64_decode_string("+/8=", Base64Options()), std::string("\xFB\xFF", 2));
	Base64Options url_strict;
	url_strict.strict=true;
	url_strict.set_url_safe_abc();
	check_base64_error("8+/", url_strict, "Invalid base64 char on position 1 is detected");

	// Точные тексты ошибок BASE64_FORMAT в strict-режиме.
	check_base64_error("YW!Jj", strict_ws, "Invalid base64 char on position 2 is detected");
	check_base64_error("=YWFh", strict_ws, "Unexpected '=' on position 0 is detected");
	check_base64_error("Y===WFh", strict_ws, "Unexpected '=' on position 1 is detected");
	check_base64_error("YW=Fh", strict_ws, "Unexpected '=' on position 2 is detected");
	check_base64_error("YQ=", strict_ws, "Unexpected end of chars");
	check_base64_error("Y", strict_ws, "Unexpected end of chars");
	check_base64_error("YWJjZGVm!", strict_ws, "Invalid base64 char on position 8 is detected");
	check_base64_error("YWJjZGVm=", strict_ws, "Unexpected '=' on position 8 is detected");
	check_base64_error("YWJjZGVmZg", strict_ws, "Unexpected end of chars");

	// fix_line_breaks после декодирования: \r\n и одиночный \r переходят в \n.
	std::string line_breaks=base64_decode_string("YQ0KYg1jCg==", Base64Options());
	CHECK_EQ(line_breaks, std::string("a\r\nb\rc\n"));
	size_t line_length=line_breaks.size();
	fix_line_breaks(&line_breaks[0], line_length);
	line_breaks.resize(line_length);
	CHECK_EQ(line_breaks, std::string("a\nb\nc\n"));
}

static void test_replace_fast_paths() {
	String dash("-"), plus("+"), empty_to("");
	String src1("a-b-c-");
	Dictionary d_dash(dash, plus);
	CHECK_EQ(bytes(src1.replace(d_dash)), std::string("a+b+c+"));
	CHECK_EQ(src1.replace(d_dash).length(), 6u);

	// Перекрывающиеся вхождения не накладываются: поиск идёт после найденного шаблона.
	String overlap("aaaa"), overlap_odd("aaa"), aa("aa"), b("b");
	Dictionary d_overlap(aa, b);
	CHECK_EQ(bytes(overlap.replace(d_overlap)), std::string("bb"));
	CHECK_EQ(bytes(overlap_odd.replace(d_overlap)), std::string("ba"));

	// Вставленный текст не сканируется повторно.
	String x("x"), yx("yx"), a("a"), aa2("aa");
	Dictionary d_insert(x, yx);
	Dictionary d_grow(a, aa2);
	CHECK_EQ(bytes(x.replace(d_insert)), std::string("yx"));
	CHECK_EQ(bytes(a.replace(d_grow)), std::string("aa"));

	// Длинный шаблон, отсутствие совпадений и удаление.
	String short_src("abc"), long_from("abcdef"), exact("abcdef"), x_to("x");
	Dictionary d_long(long_from, x_to);
	CHECK_EQ(bytes(short_src.replace(d_long)), std::string("abc"));
	CHECK_EQ(bytes(exact.replace(d_long)), std::string("x"));
	String miss_from("zzz");
	Dictionary d_miss(miss_from, x_to);
	const String& missed=short_src.replace(d_miss);
	CHECK_EQ(bytes(missed), std::string("abc"));
	CHECK_EQ(&missed, &short_src);

	String del_src("a-b-c"), only_sep("---");
	Dictionary d_delete(dash, empty_to);
	CHECK_EQ(bytes(del_src.replace(d_delete)), std::string("abc"));
	CHECK_EQ(bytes(only_sep.replace(d_delete)), std::string(""));
	CHECK_EQ(only_sep.replace(d_delete).length(), 0u);

	// Пустой from в форме Dictionary(from,to) ничего не заменяет.
	String empty_from("");
	Dictionary d_empty(empty_from, plus);
	CHECK_EQ(d_empty.count(), 0u);
	CHECK_EQ(bytes(src1.replace(d_empty)), bytes(src1));

	// Кириллица и UTF-8, а также CORD-разрыв внутри совпадения.
	String ru("Привет, мир!"), mir("мир"), drug("друг");
	Dictionary d_ru(mir, drug);
	CHECK_EQ(bytes(ru.replace(d_ru)), std::string("Привет, друг!"));
	String rope=make_rope_string(std::string("abcd"), String::L_CLEAN);
	String bc("bc"), big_x("X");
	Dictionary d_bc(bc, big_x);
	CHECK_EQ(bytes(rope.replace(d_bc)), std::string("aXd"));

	// Границы taint/языков: замена получает языки вставляемой строки,
	// а срезы исходной строки сохраняют свои языки и смещения.
	String src_l("a-b", String::L_CLEAN);
	String repl_l("X", String::L_HTML);
	repl_l.append(String("Y", String::L_TAINTED), String::L_JSON);
	CHECK_EQ(visible_langs(repl_l), std::string("HS"));
	Dictionary d_l(dash, repl_l);
	const String& replaced_l=src_l.replace(d_l);
	CHECK_EQ(bytes(replaced_l), std::string("aXYb"));
	CHECK_EQ(visible_langs(replaced_l), std::string("0HS0"));

	String src_t("a-b", String::L_CLEAN);
	String repl_t("Z", String::L_TAINTED);
	Dictionary d_t(dash, repl_t);
	const String& replaced_t=src_t.replace(d_t);
	CHECK_EQ(bytes(replaced_t), std::string("aZb"));
	CHECK_EQ(visible_langs(replaced_t), std::string("0T0"));

	String lang_src("ab", String::L_CLEAN);
	lang_src.append(String("-cd", String::L_HTML), String::L_AS_IS);
	lang_src.append(String("-ef", String::L_TAINTED), String::L_JSON);
	Dictionary d_lang_dash(dash, plus);
	const String& lang_result=lang_src.replace(d_lang_dash);
	CHECK_EQ(bytes(lang_result), std::string("ab+cd+ef"));
	CHECK_EQ(visible_langs(lang_result), std::string("000HH0SS"));

	// Встроенный NUL в исходной строке и в замене сохраняется.
	std::string nul_src_data("a\0b", 3);
	String nul_src=make_cord_string(nul_src_data, String::L_CLEAN);
	String a_from("a"), b_from("b");
	Dictionary d_nul_a(a_from, x_to);
	CHECK_EQ(bytes(nul_src.replace(d_nul_a)), std::string("x\0b", 3));
	Dictionary d_nul_b(b_from, x_to);
	CHECK_EQ(bytes(nul_src.replace(d_nul_b)), nul_src_data);

	std::string repl_nul_data("X\0Y", 3);
	String repl_nul=make_cord_string(repl_nul_data, String::L_CLEAN);
	String sep_src("a-b");
	Dictionary d_nul_to(dash, repl_nul);
	CHECK_EQ(bytes(sep_src.replace(d_nul_to)), std::string("aX\0Yb", 5));

	String lead_src("a");
	std::string lead_to_data("\0X", 2);
	String lead_to=make_cord_string(lead_to_data, String::L_CLEAN);
	Dictionary d_lead_to(a, lead_to);
	CHECK_EQ(bytes(lead_src.replace(d_lead_to)), std::string("\0X", 2));
}

static void test_charsets() {
	Charset& utf8=pa_charsets.get_direct("UTF-8");
	Charset& latin1=pa_charsets.get_direct("ISO-8859-1");
	Request_charsets charsets(utf8, utf8, utf8);
	load_config_charset(charsets, "windows-1251");
	Charset& win1251=pa_charsets.get_direct("WINDOWS-1251");

	String::C source("Привет", std::strlen("Привет"));
	String::C encoded=Charset::transcode(source, utf8, win1251);
	CHECK_EQ(encoded.length, 6u);
	String::C decoded=Charset::transcode(encoded, win1251, utf8);
	CHECK_EQ(std::string(decoded.str, decoded.length), std::string("Привет"));
	CHECK_EQ(std::string(latin1.NAME().cstr()), std::string("ISO-8859-1"));

	static const char* more[]={ "cp866", "koi8-r", "koi8-u", "windows-1250", "windows-1254", "windows-1257", "x-mac-cyrillic" };
	for(size_t i=0; i<sizeof(more)/sizeof(more[0]); i++)
		load_config_charset(charsets, more[i]);
	for(size_t i=0; i<sizeof(more)/sizeof(more[0]); i++) {
		Charset& charset=pa_charsets.get(String::Body(more[i]));
		String word("Hello, 123!");
		String::C out=Charset::transcode(String::C("Hello, 123!", 11), utf8, charset);
		String::C back=Charset::transcode(out, charset, utf8);
		CHECK_EQ(std::string(back.str, back.length), std::string("Hello, 123!"));
		CHECK_EQ(word.length(charset), 11u);
	}

	try {
		pa_charsets.get(String::Body("no-such-charset"));
		CHECK(false);
	} catch(const Exception& e) {
		CHECK_STREQ(e.comment(), "unknown charset");
		CHECK_STREQ(e.type(), PARSER_RUNTIME);
	}

	String special("a<b&c>\"'");
	String::C escaped_string=Charset::escape(String::C(special.cstr(), special.length()), utf8);
	CHECK_EQ(std::string(escaped_string.str, escaped_string.length), std::string("a%3Cb%26c%3E%22%27"));
	String::C escaped_json=Charset::escape_JSON(String::C(special.cstr(), special.length()), utf8);
	CHECK(std::string(escaped_json.str, escaped_json.length).find("\\\"")!=std::string::npos);
}

static void test_taint_and_languages() {
	String raw("ab", String::L_CLEAN);
	String tainted("cd", String::L_TAINTED);
	String joined(raw);
	joined.append(tainted, String::L_AS_IS);
	String out;
	tainted.append_to(out, String::L_HTML);
	CHECK_EQ(bytes(out), std::string("cd"));
	CHECK_STREQ(joined.visualize_langs(), "00AA");
	CHECK(joined.check_lang(String::L_CLEAN, 0, 2));
	CHECK(joined.check_lang(String::L_HTML, 0, 2));
	CHECK(!tainted.check_lang(String::L_AS_IS, 0, 2));

	String html("<b>&", String::L_TAINTED);
	String::Body escaped=html.cstr_to_string_body_untaint(String::L_HTML, 0, 0);
	CHECK_EQ(bytes(escaped), std::string("&lt;b&gt;&amp;"));
	String as_is("x<y", String::L_TAINTED);
	CHECK_EQ(bytes(as_is.cstr_to_string_body_untaint(String::L_AS_IS, 0, 0)), std::string("x<y"));

}

static bool valid_utf8(const std::string& s) {
	const unsigned char* p=(const unsigned char*)s.data();
	size_t n=s.size();
	for(size_t i=0; i<n; ) {
		unsigned char c=p[i];
		size_t length;
		if(c<0x80)
			length=1;
		else if(c>=0xC2 && c<=0xDF) {
			if(i+1>=n || (p[i+1]&0xC0)!=0x80)
				return false;
			length=2;
		} else if(c>=0xE0 && c<=0xEF) {
			if(i+2>=n)
				return false;
			unsigned char b1=p[i+1], b2=p[i+2];
			if(b1<0x80 || b1>0xBF || b2<0x80 || b2>0xBF)
				return false;
			if((c==0xE0 && b1<0xA0) || (c==0xED && b1>0x9F))
				return false;
			length=3;
		} else if(c>=0xF0 && c<=0xF4) {
			if(i+3>=n)
				return false;
			unsigned char b1=p[i+1], b2=p[i+2], b3=p[i+3];
			if(b1<0x80 || b1>0xBF || b2<0x80 || b2>0xBF || b3<0x80 || b3>0xBF)
				return false;
			if((c==0xF0 && b1<0x90) || (c==0xF4 && b1>0x8F))
				return false;
			length=4;
		} else
			return false;
		i+=length;
	}
	return true;
}

// Структурная проверка JSON-экранирования; строгий UTF-8 проверяется oracle.
static bool valid_json_string(const std::string& s) {
	for(size_t i=0; i<s.size(); i++) {
		unsigned char c=(unsigned char)s[i];
		if(c<0x20 || c=='"')
			return false;
		if(c!='\\')
			continue;
		if(++i>=s.size())
			return false;
		char e=s[i];
		if(e=='u') {
			if(i+4>=s.size())
				return false;
			for(int j=1; j<=4; j++)
				if(!std::isxdigit((unsigned char)s[i+j]))
					return false;
			i+=4;
		} else if(!std::strchr("\"\\/bfnrt", e))
			return false;
	}
	return true;
}

static bool valid_html_escaped(const std::string& s) {
	for(size_t i=0; i<s.size(); i++) {
		char c=s[i];
		if(c=='<' || c=='>' || c=='"' || c=='\'')
			return false;
		if(c=='&') {
			size_t rest=s.find(';', i);
			if(rest==std::string::npos)
				return false;
			std::string entity=s.substr(i, rest-i+1);
			if(entity!="&amp;" && entity!="&lt;" && entity!="&gt;" && entity!="&quot;" && entity!="&apos;" && entity.compare(0,2,"&#")!=0)
				return false;
			i=rest;
		}
	}
	return true;
}

// Структурная проверка JS-экранирования; строгий UTF-8 проверяется oracle.
static bool js_safe(const std::string& s) {
	for(size_t i=0; i<s.size(); i++) {
		unsigned char c=static_cast<unsigned char>(s[i]);
		if(c=='<' || c=='>' || c=='&' || c=='"' || c=='\'' || c=='\n' || c=='\r')
			return false;
		if(c==0xE2 && i+2<s.size() && static_cast<unsigned char>(s[i+1])==0x80
			&& (static_cast<unsigned char>(s[i+2])==0xA8 || static_cast<unsigned char>(s[i+2])==0xA9))
			return false;
		if(c!='\\')
			continue;
		if(++i>=s.size())
			return false;
		char e=s[i];
		if(e=='\\' || e=='n' || e=='r')
			continue;
		if(e=='x') {
			if(i+2>=s.size() || !std::isxdigit((unsigned char)s[i+1]) || !std::isxdigit((unsigned char)s[i+2]))
				return false;
			i+=2;
			continue;
		}
		if(e=='u') {
			if(i+4>=s.size() || !std::isxdigit((unsigned char)s[i+1]) || !std::isxdigit((unsigned char)s[i+2])
				|| !std::isxdigit((unsigned char)s[i+3]) || !std::isxdigit((unsigned char)s[i+4]))
				return false;
			i+=4;
			continue;
		}
		return false;
	}
	return true;
}

static bool regex_escaped(const std::string& s) {
	for(size_t i=0; i<s.size(); ) {
		char c=s[i++];
		if(c=='\\') {
			if(i>=s.size())
				return false;
			i++;
			continue;
		}
		if(std::strchr("\\^$.[]|()?*+{}-", c))
			return false;
	}
	return true;
}

static bool parser_code_escaped(const std::string& s) {
	for(size_t i=0; i<s.size(); ) {
		char c=s[i++];
		if(c=='^') {
			if(i>=s.size())
				return false;
			i++;
			continue;
		}
		if(std::strchr("^$;@()[]{}:#\"", c))
			return false;
	}
	return true;
}

static bool file_spec_safe(const std::string& s) {
	for(size_t i=0; i<s.size(); i++) {
		char c=s[i];
		if(std::strchr("*?\"<>|", c))
			return false;
		if(c==':') {
#ifdef WIN32
			if(i==1)
				continue;
#endif
			return false;
		}
	}
	return true;
}

static bool http_header_safe(const std::string& s) {
	return s.find('\r')==std::string::npos && s.find('\n')==std::string::npos;
}

static bool sql_quotes_balanced(const std::string& s) {
	for(size_t i=0; i<s.size(); i++) {
		if(s[i]!='\'')
			continue;
		if(i+1>=s.size() || s[i+1]!='\'')
			return false;
		i++;
	}
	return true;
}

static bool uri_safe(const std::string& s) {
	for(size_t i=0; i<s.size(); i++) {
		unsigned char c=(unsigned char)s[i];
		if(c=='%' && i+2<s.size() && std::isxdigit((unsigned char)s[i+1]) && std::isxdigit((unsigned char)s[i+2])) {
			i+=2;
			continue;
		}
		if(!(pa_isalnum(c) || std::strchr("_-./*", c)!=0))
			return false;
	}
	return true;
}

static bool valid_percent_output(const std::string& s, bool allow_question_mark=false);

static bool language_oracle_ok(String::Language lang, const std::string& input, const std::string& out, bool require_utf8=true) {
	switch(static_cast<String::Language>(lang & ~String::L_OPTIMIZE_BIT)) {
	case String::L_HTML:
	case String::L_XML:
		return valid_html_escaped(out);
	case String::L_JSON:
		return (!require_utf8 || valid_utf8(out)) && valid_json_string(out);
	case String::L_JS:
		return (!require_utf8 || valid_utf8(out)) && js_safe(out);
	case String::L_URI:
		return uri_safe(out);
	case String::L_REGEX:
		return regex_escaped(out);
	case String::L_PARSER_CODE:
		return parser_code_escaped(out);
	case String::L_FILE_SPEC:
		return file_spec_safe(out);
	case String::L_HTTP_HEADER:
		return http_header_safe(out);
	case String::L_HTTP_COOKIE:
		return valid_percent_output(out, input.find('\0')!=std::string::npos);
	case String::L_SQL:
		return sql_quotes_balanced(out);
	case String::L_MAIL_HEADER:
		return http_header_safe(out) && !out.empty();
	case String::L_AS_IS:
	case String::L_CLEAN:
	case String::L_TAINTED:
		return out==input;
	default:
		return false;
	}
}

static void test_security_oracle() {
	Charset& utf8=pa_charsets.get_direct("UTF-8");
	Request_charsets charsets(utf8, utf8, utf8);
	static const String::Language langs[]={ String::L_HTML, String::L_XML, String::L_JSON, String::L_JS, String::L_URI, String::L_REGEX, String::L_PARSER_CODE, String::L_FILE_SPEC, String::L_HTTP_HEADER, String::L_AS_IS };
	static const char* dangerous="<>&\"'\\\n\r\t";
	for(size_t l=0; l<sizeof(langs)/sizeof(langs[0]); l++) {
		std::string input(dangerous);
		std::string out=untainted(input, langs[l], &charsets);
		CHECK(language_oracle_ok(langs[l], input, out));
	}

	for(int byte=1; byte<=255; byte++) {
		std::string input;
		input.push_back('A');
		input.push_back((char)byte);
		CHECK(language_oracle_ok(String::L_URI, input, untainted(input, String::L_URI, &charsets)));
		CHECK(language_oracle_ok(String::L_JSON, input, untainted(input, String::L_JSON, &charsets)));
	}

#ifdef WIN32
	CHECK_EQ(untainted("a: b*?", String::L_FILE_SPEC, &charsets), std::string("a: b_2A_3F"));
#else
	CHECK_EQ(untainted("a: b*?", String::L_FILE_SPEC, &charsets), std::string("a_3A b_2A_3F"));
#endif
	CHECK_EQ(untainted("a\r\nb", String::L_HTTP_HEADER, &charsets), std::string("a  b"));
	CHECK_EQ(untainted("^$;@()[]{}:#\"", String::L_PARSER_CODE, &charsets).find("^^"), size_t(0));
	CHECK(untainted("\\^$.[]|()?*+{}-", String::L_REGEX, &charsets).find("\\\\^")!=std::string::npos);
	CHECK_EQ(untainted("a\x01\x03z", String::L_AS_IS, &charsets), std::string("a\x01\x03z", 4));

	// NUL не должен пропадать: он экранируется там, где язык это определяет.
	std::string nul("A\0B", 3);
	std::string json=untainted(nul, String::L_JSON, &charsets);
	CHECK(json.find("\\u0000")!=std::string::npos || json.find("\\u00")!=std::string::npos);

	// SQL без соединения падает с определённым сообщением.
	String sql_input("a'b", String::L_TAINTED);
	try {
		sql_input.cstr_to_string_body_untaint(String::L_SQL, 0, &charsets);
		CHECK(false);
	} catch(const Exception& e) {
		CHECK_STREQ(e.comment(), "untaint in SQL language failed - no connection specified");
	}

	// file-spec и режимы безопасности путей.
	String path("a/../b\\c");
	pa_path_safety=PATH_SAFETY_NONE;
	CHECK_EQ(bytes(backslashes_to_slashes(path)), std::string("a/../b/c"));
	pa_path_safety=PATH_SAFETY_DEFAULT;
	CHECK_EQ(bytes(backslashes_to_slashes(path)), std::string("a/../b/c"));
	pa_path_safety=PATH_SAFETY_MAX;
	String tainted_path("a/../b\\c", String::L_TAINTED);
	CHECK_EQ(bytes(backslashes_to_slashes(tainted_path)).find("_2F"), size_t(1));
	pa_path_safety=PATH_SAFETY_DEFAULT;
}

static void test_shared_data_and_state() {
	CHECK_EQ(String::Empty.length(), 0u);
	CHECK_EQ(bytes(String::Empty), std::string(""));
	String first("one");
	String second("two");
	String copy;
	copy<<first;
	CHECK_EQ(bytes(copy), std::string("one"));
	CHECK_EQ(bytes(second), std::string("two"));
	for(int i=0; i<100; i++) {
		String scratch("scratch");
		scratch<<copy;
		CHECK_EQ(bytes(scratch), std::string("scratchone"));
	}
	CHECK_EQ(bytes(String::Empty), std::string(""));
	CHECK_EQ(bytes(first), std::string("one"));
	CHECK_EQ(bytes(copy), std::string("one"));
}

static void test_utf8_matrix_and_caches() {
	Charset& utf8=pa_charsets.get_direct("UTF-8");
	struct Utf8_sample {
		const char* text;
		bool truncated_at_end;
	};
	static const Utf8_sample samples[]={
		{ "", false }, { "ascii", false }, { "Привет", false }, { "😀", false },
		{ "\xD0", true }, { "\xE2\x80", true }, { "\xF0\x9F\x98", true },
		{ "\xED\xA0\x80", false }, { "\xF8\x88\x80\x80\x80", false },
		{ "\xFC\x84\x80\x80\x80\x80", false },
		{ "?", false }, { "%XX", false }, { "%uD83D", false },
		{ "&#72;", false }, { "A\x01\x03B", false }
	};
	for(size_t i=0; i<sizeof(samples)/sizeof(samples[0]); i++) {
		std::string input(samples[i].text);
		// Обрезанный в конце хвост не считается символом; байтовые операции
		// и change_case для таких образцов всё равно проверяются.
		const bool truncated_at_end=samples[i].truncated_at_end;
		for(int form=0; form<2; form++) {
			String value=form ? make_rope_string(input, String::L_CLEAN) : make_cord_string(input, String::L_CLEAN);
			size_t len1=value.length(utf8);
			if(truncated_at_end) {
				CHECK_EQ(value.length(), input.size());
				CHECK_EQ(len1, 0u);
				CHECK_EQ(bytes(value.mid(utf8, 0, 1)), std::string());
			} else {
				size_t len2=value.length(utf8);
				CHECK_EQ(len1, len2);
				CHECK_EQ(bytes(value.mid(utf8, 0, len1)), input);
			}
			CHECK_EQ(bytes(value.trim()), input);
			CHECK_EQ(value.pos(input.c_str()), 0u);
			std::string upper=bytes(value.change_case(utf8, String::CC_UPPER));
			std::string lower=bytes(value.change_case(utf8, String::CC_LOWER));
			CHECK_EQ(bytes(value.change_case(utf8, String::CC_LOWER)), lower);
			CHECK_EQ(bytes(value.change_case(utf8, String::CC_UPPER)), upper);
			String::Body copy(String::C(value.cstr(), value.length()));
			uint code=copy.get_hash_code();
			CHECK_EQ(code, copy.get_hash_code());
			copy.append('!');
			uint after=copy.get_hash_code();
			if(code)
				CHECK_EQ(after, code);
			else
				CHECK(after!=0); // нулевой хеш считается отсутствием кэша
		}
	}

	// Astral-символы с регистром (Deseret U+10400) остаются как есть:
	// таблицы change_case UTF-16 не покрывают кодовые точки выше U+FFFF.
	String ascii_edges("AZaz@[`{");
	CHECK_EQ(bytes(ascii_edges.change_case(utf8, String::CC_UPPER)), std::string("AZAZ@[`{"));
	CHECK_EQ(bytes(ascii_edges.change_case(utf8, String::CC_LOWER)), std::string("azaz@[`{"));
	std::string nul_case_text("A\0B", 3);
	String nul_case=make_cord_string(nul_case_text, String::L_CLEAN);
	CHECK_EQ(bytes(nul_case.change_case(utf8, String::CC_UPPER)), std::string("A?B"));
	CHECK_EQ(bytes(nul_case.change_case(utf8, String::CC_LOWER)), std::string("a?b"));
	std::string ascii_all;
	std::string expected_upper_all;
	std::string expected_lower_all;
	for(int byte=0; byte<128; byte++) {
		char c=(char)byte;
		ascii_all.push_back(c);
		char up=(byte>='a' && byte<='z') ? (char)(byte-32) : c;
		char low=(byte>='A' && byte<='Z') ? (char)(byte+32) : c;
		expected_upper_all.push_back(byte ? up : '?');
		expected_lower_all.push_back(byte ? low : '?');
	}
	String ascii_all_string=make_cord_string(ascii_all, String::L_CLEAN);
	CHECK_EQ(bytes(ascii_all_string.change_case(utf8, String::CC_UPPER)), expected_upper_all);
	CHECK_EQ(bytes(ascii_all_string.change_case(utf8, String::CC_LOWER)), expected_lower_all);
	String astral_cased("𐐀𐐨");
	CHECK_EQ(astral_cased.length(utf8), 2u);
	CHECK_EQ(bytes(astral_cased.change_case(utf8, String::CC_UPPER)), bytes(astral_cased));
	CHECK_EQ(bytes(astral_cased.change_case(utf8, String::CC_LOWER)), bytes(astral_cased));

	// Кэши сбрасываются при изменении Body.
	String::Body body("cache");
	CHECK_EQ(body.length(), 5u);
	body.append('d');
	CHECK_EQ(bytes(body), std::string("cached"));
	body.clear();
	CHECK_EQ(body.length(), 0u);

}

static void test_length_utf8_ascii_scan() {
	Charset& utf8=pa_charsets.get_direct("UTF-8");
	for(size_t n=0; n<=20; n++) {
		std::string input(n, 'a');
		String flat=make_cord_string(input, String::L_CLEAN);
		String rope=make_rope_string(input, String::L_CLEAN);
		CHECK_EQ(flat.length(utf8), n);
		CHECK_EQ(rope.length(utf8), n);
	}
	std::string mixed=std::string(17, 'a') + "Привет" + std::string(9, 'b') +
		std::string("\xF8\x88\x80\x80\x80", 5) + std::string("\xE2\x80", 2);
	String flat=make_cord_string(mixed, String::L_CLEAN);
	String rope=make_rope_string(mixed, String::L_CLEAN);
	CHECK_EQ(flat.length(utf8), 17u + 6u + 9u + 1u);
	CHECK_EQ(rope.length(utf8), 17u + 6u + 9u + 1u);
	CHECK_EQ(bytes(flat.mid(utf8, 0, 17u + 6u + 9u + 1u)), mixed.substr(0, 17u + 12u + 9u + 5u));

	// NUL — обычный ASCII-байт; legacy-лиды 0xF8–0xFF дают 5–6-байтный символ,
	// а обрезанный хвост после ASCII-серии не считается символом.
	std::string with_nul("ab\0cd", 5);
	CHECK_EQ(make_cord_string(with_nul, String::L_CLEAN).length(utf8), 5u);
	CHECK_EQ(make_cord_string(with_nul, String::L_CLEAN).mid(utf8, 0, 5).length(utf8), 5u);
	for(unsigned int lead=0xF8; lead<=0xFF; lead++) {
		size_t bytes_count=lead<0xFC ? 5u : 6u;
		std::string sequence(1, (char)lead);
		sequence.append(bytes_count-1, '\x80');
		CHECK_EQ(make_cord_string(std::string(9, 'a') + sequence, String::L_CLEAN).length(utf8), 10u);
		CHECK_EQ(make_rope_string(std::string(9, 'a') + sequence, String::L_CLEAN).length(utf8), 10u);
		CHECK_EQ(make_cord_string(std::string(9, 'a') + sequence.substr(0, bytes_count-1), String::L_CLEAN).length(utf8), 9u);
	}
}

static size_t reference_utf8_byte_pos(const XMLByte* srcBegin, const XMLByte* srcEnd, size_t charPos) {
	const XMLByte* ptr=srcBegin;
	while(charPos && ptr && ptr<srcEnd) {
		unsigned int step=lengthUTF8Char(*ptr);
		if(step>(size_t)(srcEnd-ptr))
			break;
		ptr+=step;
		charPos--;
	}
	return ptr-srcBegin;
}

static bool reference_utf8_char_pos(const XMLByte* srcBegin, const XMLByte* srcEnd, size_t bytePos, size_t& result) {
	size_t charPos=0;
	const XMLByte* ptr=srcBegin;
	const XMLByte* ptrEnd=srcBegin+bytePos;
	while(ptr && ptr<srcEnd) {
		unsigned int step=lengthUTF8Char(*ptr);
		if(step>(size_t)(srcEnd-ptr))
			return false;
		ptr+=step;
		if(ptr>ptrEnd) {
			result=charPos;
			return true;
		}
		charPos++;
	}
	return false;
}

static std::vector<std::string> reference_utf8_chars(const std::string& text) {
	std::vector<std::string> result;
	const XMLByte* begin=(const XMLByte*)text.data();
	const XMLByte* ptr=begin;
	const XMLByte* end=begin+text.size();
	while(ptr<end) {
		unsigned int step=lengthUTF8Char(*ptr);
		if(step>(size_t)(end-ptr))
			break;
		result.push_back(text.substr((size_t)(ptr-begin), step));
		ptr+=step;
	}
	return result;
}

static std::string reference_chars_slice(const std::vector<std::string>& chars, size_t from, size_t to) {
	if(from>=to || from>=chars.size())
		return std::string();
	size_t end=std::min(to, chars.size());
	std::string result;
	for(size_t i=from; i<end; i++)
		result+=chars[i];
	return result;
}

static std::string reference_right(const std::vector<std::string>& chars, size_t n) {
	size_t from=n<chars.size() ? chars.size()-n : 0;
	return reference_chars_slice(chars, from, chars.size());
}

static void test_utf8_position_fast_paths() {
	Charset& utf8=pa_charsets.get_direct("UTF-8");
	std::vector<std::string> samples;
	samples.push_back("");
	samples.push_back("a");
	samples.push_back("abcdefgh");
	samples.push_back(std::string(17, 'a') + "Привет" + "😀 A");
	samples.push_back("\xED\xA0\x80");
	samples.push_back("\xF8\x88\x80\x80\x80");
	samples.push_back("\xFC\x84\x80\x80\x80\x80");
	samples.push_back("A\xD0");
	samples.push_back("A\xE2\x80");
	samples.push_back("ab\xF8\x88\x80\x80");
	samples.push_back("abc\xFF");
	for(size_t si=0; si<samples.size(); si++) {
		const std::string& text=samples[si];
		const XMLByte* begin=(const XMLByte*)text.data();
		const XMLByte* end=begin+text.size();
		for(size_t charPos=0; charPos<=text.size()+2; charPos++)
			CHECK_EQ(getUTF8BytePos(begin, end, charPos), reference_utf8_byte_pos(begin, end, charPos));
		for(size_t bytePos=0; bytePos<=text.size()+1; bytePos++) {
			size_t expected=0;
			bool expected_ok=reference_utf8_char_pos(begin, end, bytePos, expected);
			bool threw=false;
			size_t actual=0;
			try {
				actual=getUTF8CharPos(begin, end, bytePos);
			} catch(const Exception&) {
				threw=true;
			}
			CHECK_EQ(threw, !expected_ok);
			if(expected_ok && !threw)
				CHECK_EQ(actual, expected);
		}
	}
	CHECK_EQ(getUTF8BytePos(0, 0, 5), 0u);

	std::vector<std::string> texts=samples;
	texts.push_back(std::string("A\0B\0C", 5));
	for(size_t ti=0; ti<texts.size(); ti++) {
		const std::string& text=texts[ti];
		std::vector<std::string> chars=reference_utf8_chars(text);
		bool has_nul=text.find('\0')!=std::string::npos;
		for(int form=0; form<(has_nul ? 1 : 2); form++) {
			String value=form ? make_rope_string(text, String::L_CLEAN) : make_cord_string(text, String::L_CLEAN);
			for(size_t from=0; from<=chars.size()+1; from++) {
				for(size_t to=from; to<=chars.size()+1; to++) {
					std::string expected=reference_chars_slice(chars, from, to);
					CHECK_EQ(bytes(value.mid(utf8, from, to)), expected);
				}
			}
			for(size_t n=0; n<=chars.size()+2; n++)
				CHECK_EQ(bytes(value.right(utf8, n)), reference_right(chars, n));
		}
	}

	String text("abcПриветdef");
	for(int form=0; form<2; form++) {
		String value=form ? make_rope_string("abcПриветdef", String::L_CLEAN) : text;
		CHECK_EQ(value.pos(utf8, String("Привет"), 0), 3u);
		CHECK_EQ(value.pos(utf8, String("def"), 0), 9u);
		CHECK_EQ(value.pos(utf8, String("def"), 9), 9u);
		CHECK_EQ(value.pos(utf8, String("def"), 10), STRING_NOT_FOUND);
		CHECK_EQ(value.pos(utf8, String("zzz"), 0), STRING_NOT_FOUND);
		CHECK_EQ(value.pos(utf8, String(""), 0), STRING_NOT_FOUND);
		CHECK_EQ(value.pos(utf8, String("a"), 100), STRING_NOT_FOUND);
		CHECK_EQ(value.rpos(utf8, String("Привет"), value.length(utf8)), 3u);
		CHECK_EQ(value.rpos(utf8, String("def"), value.length(utf8)), 9u);
		CHECK_EQ(value.rpos(utf8, String("def"), 5), STRING_NOT_FOUND);
		CHECK_EQ(value.rpos(utf8, String("zzz"), value.length(utf8)), STRING_NOT_FOUND);
	}
	String repeated("Hello Привет Hello");
	for(int form=0; form<2; form++) {
		String value=form ? make_rope_string("Hello Привет Hello", String::L_CLEAN) : repeated;
		CHECK_EQ(value.pos(utf8, String("Hello"), 0), 0u);
		CHECK_EQ(value.pos(utf8, String("Hello"), 1), 13u);
		CHECK_EQ(value.rpos(utf8, String("Hello"), value.length(utf8)), 13u);
		CHECK_EQ(value.rpos(utf8, String("Hello"), 12), 0u);
		CHECK_EQ(value.rpos(utf8, String("Hello"), 13), 13u);
	}
	std::string nul_text("A\0B", 3);
	String with_nul=make_cord_string(nul_text, String::L_CLEAN);
	CHECK_EQ(with_nul.pos(utf8, String("B"), 0), 2u);
	CHECK_EQ(with_nul.rpos(utf8, String("B"), with_nul.length(utf8)), 2u);
}

static void test_utf8_truncated_bounds() {
	Charset& utf8=pa_charsets.get_direct("UTF-8");
	struct Truncated_sample {
		std::string input;
		size_t chars;
		std::string prefix;
	};
	static const Truncated_sample samples[]={
		{ std::string("\xD0", 1), 0, "" },
		{ std::string("\xE2\x80", 2), 0, "" },
		{ std::string("\xF0\x9F\x98", 3), 0, "" },
		{ std::string("A") + "\xD0", 1, "A" },
		{ std::string("A") + "\xE2\x80", 1, "A" },
		{ std::string("A") + "\xF0\x9F\x98", 1, "A" },
		{ std::string("A") + "\xD0" + "B", 2, std::string("A") + "\xD0" + "B" }
	};
	for(size_t i=0; i<sizeof(samples)/sizeof(samples[0]); i++) {
		const Truncated_sample& sample=samples[i];
		const XMLByte* src=(const XMLByte*)sample.input.data();
		const XMLByte* end=src+sample.input.size();
		CHECK_EQ(lengthUTF8(src, end), sample.chars);
		CHECK_EQ(getUTF8BytePos(src, end, sample.chars), sample.prefix.size());
		CHECK_EQ(getUTF8BytePos(src, end, sample.chars+10), sample.prefix.size());
		if(sample.prefix.size()!=sample.input.size()) {
			try {
				getUTF8CharPos(src, end, sample.prefix.size());
				CHECK(false);
			} catch(const Exception& e) {
				CHECK_STREQ(e.comment(), "Error conversion byte pos to char pos");
			}
		}
		for(int form=0; form<2; form++) {
			String value=form ? make_rope_string(sample.input, String::L_CLEAN) : make_cord_string(sample.input, String::L_CLEAN);
			CHECK_EQ(value.length(utf8), sample.chars);
			CHECK_EQ(bytes(value.mid(utf8, 0, sample.chars)), sample.prefix);
			CHECK_EQ(bytes(value.mid(utf8, 0, sample.chars+10)), sample.prefix);
			CHECK_EQ(bytes(value.right(utf8, sample.chars)), sample.prefix);
			CHECK_EQ(bytes(value.right(utf8, sample.chars+10)), sample.prefix);
		}
	}
	String with_prefix=make_cord_string(std::string("AB") + "\xD0", String::L_CLEAN);
	CHECK_EQ(bytes(with_prefix.mid(utf8, 1, 2)), std::string("B"));
	CHECK_EQ(bytes(with_prefix.mid(utf8, 1, 5)), std::string("B"));
	CHECK_EQ(bytes(with_prefix.right(utf8, 0)), std::string(""));
	CHECK_EQ(bytes(with_prefix.right(utf8, 1)), std::string("B"));
	CHECK_EQ(bytes(with_prefix.right(utf8, 5)), std::string("AB"));
	CHECK_EQ(with_prefix.pos(utf8, String("A"), 0), 0u);
	CHECK_EQ(with_prefix.pos(utf8, String("B"), 0), 1u);
	CHECK_EQ(with_prefix.pos(utf8, String("A"), 10), STRING_NOT_FOUND);
	CHECK_EQ(with_prefix.pos(utf8, String("B"), 10), STRING_NOT_FOUND);
	CHECK_EQ(with_prefix.rpos(utf8, String("B"), 10), 1u);
	CHECK_EQ(with_prefix.rpos(utf8, String("A"), 10), 0u);
	CHECK_EQ(with_prefix.pos(utf8, String("\xD0"), 0), STRING_NOT_FOUND);
	CHECK_EQ(with_prefix.pos(utf8, String("\xD0"), 10), STRING_NOT_FOUND);
	CHECK_EQ(with_prefix.rpos(utf8, String("\xD0"), 10), STRING_NOT_FOUND);
	String truncated_only=make_cord_string(std::string("\xD0"), String::L_CLEAN);
	CHECK_EQ(truncated_only.pos(utf8, String("\xD0"), 0), STRING_NOT_FOUND);
	std::string long_input(50, 'a');
	long_input+="\xE2\x80";
	for(int form=0; form<2; form++) {
		String value=form ? make_rope_string(long_input, String::L_CLEAN) : make_cord_string(long_input, String::L_CLEAN);
		std::string prefix(50, 'a');
		CHECK_EQ(value.length(utf8), 50u);
		CHECK_EQ(bytes(value.right(utf8, 0)), std::string(""));
		CHECK_EQ(bytes(value.right(utf8, 1)), std::string("a"));
		CHECK_EQ(bytes(value.right(utf8, 50)), prefix);
		CHECK_EQ(bytes(value.right(utf8, 100)), prefix);
		CHECK_EQ(bytes(value.mid(utf8, 49, 51)), std::string("a"));
	}
}

static void test_more_languages_and_whitespace() {
	Charset& utf8=pa_charsets.get_direct("UTF-8");
	Request_charsets cs(utf8, utf8, utf8);
	std::string mail=untainted("Привет, мир", String::L_MAIL_HEADER, &cs);
	CHECK(!mail.empty());
	std::string optimized=untainted("a  \n b", static_cast<String::Language>(String::L_HTML|String::L_OPTIMIZE_BIT), &cs);
	CHECK_EQ(optimized, std::string("a b"));
	String::Body empty=String("", String::L_TAINTED).cstr_to_string_body_untaint(String::L_HTML, 0, &cs);
	CHECK_EQ(bytes(empty), std::string(""));
}

class Test_sql_driver: public SQL_Driver {
public:
	int api_version() { return SQL_DRIVER_API_VERSION; }
	const char* initialize(char*) { return 0; }
	void connect(char*, SQL_Driver_services&, void**) {}
	void disconnect(void*) {}
	void commit(void*) {}
	void rollback(void*) {}
	bool ping(void*) { return true; }
	const char* quote(void*, const char* str, unsigned int length) {
		std::string escaped;
		for(unsigned int i=0; i<length; i++) {
			escaped+=str[i];
			if(str[i]=='\'')
				escaped+='\'';
		}
		return pa_strdup(escaped.c_str(), escaped.size());
	}
	void query(void*, const char*, size_t, Placeholder*, unsigned long, unsigned long, SQL_Driver_query_event_handlers&) {}
};

const String& SQL_Driver_services_impl::url_without_login() const {
	return *furl;
}

void SQL_Driver_services_impl::transcode(const char* src, size_t src_length,
		const char*& dst, size_t& dst_length,
		const char*, const char*) {
	dst=src;
	dst_length=src_length;
}

struct Test_sql_environment {
	Test_sql_driver driver;
	String url;
	SQL_Connection connection;
	Test_sql_environment(): url("sql://test"), connection(url, driver, "UTF-8", "/") {}
};

static void test_string_extended() {
	Charset& utf8=pa_charsets.get_direct("UTF-8");
	String empty;
	CHECK(empty.is_empty());
	CHECK_EQ(empty.length(), 0u);
	CHECK_STREQ(empty.cstr(), "");
	CHECK_EQ(empty.first_char(), 0);
	CHECK_EQ(empty.last_char(), 0);
	CHECK_EQ(bytes(empty), std::string(""));
	CHECK(empty == String());
	CHECK(!(empty != String("")));

	String abc("abc", String::L_CLEAN);
	CHECK_EQ(abc.length(), 3u);
	CHECK_STREQ(abc.cstr(), "abc");
	CHECK_EQ(abc.first_char(), 'a');
	CHECK_EQ(abc.last_char(), 'c');
	CHECK(abc == "abc");
	CHECK(abc != "abd");
	CHECK(String("abc") == String("abc"));
	CHECK(String("abc") < String("abd"));
	CHECK(String("abd") > String("abc"));
	CHECK(String("abc") <= String("abc"));
	CHECK(String("abc") >= String("abc"));

	String built("ab", String::L_CLEAN);
	built.append_help_length("cd", 0, String::L_HTML);
	built.append_know_length("ef", 2, String::L_URI);
	built.append_strdup("gh", 0, String::L_JSON);
	built<<"ij";
	CHECK_EQ(bytes(built), std::string("abcdefghij"));
	CHECK_EQ(visible_langs(built), std::string("00HHUUSSAA"));
	CHECK(built.check_lang(String::L_URI, 4, 2));
	CHECK(!built.check_lang(String::L_HTML, 6, 1));

	String bounds("abcdef");
	CHECK_EQ(bytes(bounds.mid(0, 0)), std::string(""));
	CHECK_EQ(bytes(bounds.mid(2, 100)), std::string("cdef"));
	CHECK_EQ(bytes(bounds.mid(4, 2)), std::string(""));
	CHECK_EQ(bytes(bounds.mid(6, 8)), std::string(""));
	CHECK_EQ(bytes(bounds.mid(6, 6)), std::string(""));
	CHECK_EQ(bytes(bounds.mid(100, 200)), std::string(""));
	CHECK_EQ(bounds.pos('a'), 0u);
	CHECK_EQ(bounds.pos('f'), 5u);
	CHECK_EQ(bounds.pos('z'), STRING_NOT_FOUND);
	CHECK_EQ(bounds.pos('a', 1), STRING_NOT_FOUND);
	CHECK_EQ(bounds.pos(String::Body("")), STRING_NOT_FOUND);
	CHECK_EQ(bounds.pos(String::Body("cd")), 2u);
	CHECK_EQ(bounds.strrchr('c'), 2u);
	CHECK_EQ(bounds.strrchr('z'), STRING_NOT_FOUND);
	String repeated("ababa");
	CHECK_EQ(repeated.rpos(utf8, String("ba"), 4), 3u);
	CHECK_EQ(repeated.rpos(utf8, String("ba"), 2), 1u);
	CHECK_EQ(repeated.rpos(utf8, String("ba"), 0), STRING_NOT_FOUND);
	CHECK_EQ(repeated.rpos(utf8, String("zz"), 4), STRING_NOT_FOUND);
	CHECK_EQ(repeated.rpos(utf8, String(""), 4), STRING_NOT_FOUND);
	CHECK_EQ(repeated.rpos(utf8, String("ababa"), 10), 0u);
	CHECK_EQ(String("abc").starts_with("ab"), true);
	CHECK_EQ(String("abc").this_starts("abcd"), true);
	CHECK_EQ(String("abc").strrpbrk("ac"), 2u);
	CHECK_EQ(String("xxabcxx").rskipchars("x", 0, 6), 4u);

	size_t trim_start=0, trim_length=0;
	String::Body trim_body("xxabcxx");
	String::Body trim_result=trim_body.trim(String::TRIM_BOTH, "x", &trim_start, &trim_length);
	CHECK_EQ(bytes(trim_result), std::string("abc"));
	CHECK_EQ(trim_start, 2u);
	CHECK_EQ(trim_length, 3u);
	String slow_trim("🙂abc🙂");
	CHECK_EQ(bytes(slow_trim.trim(String::TRIM_BOTH, "🙂", &utf8)), std::string("abc"));
	CHECK_EQ(bytes(slow_trim.trim(String::TRIM_START, "🙂", &utf8)), std::string("abc🙂"));
	CHECK_EQ(bytes(slow_trim.trim(String::TRIM_END, "🙂", &utf8)), std::string("🙂abc"));
	CHECK_EQ(bytes(String("🙂🙂").trim(String::TRIM_BOTH, "🙂", &utf8)), std::string(""));
	CHECK_EQ(bytes(String("  abc  ").trim()), std::string("abc"));
	CHECK_EQ(bytes(String("").trim()), std::string(""));
	CHECK_EQ(bytes(String("abc").trim(String::TRIM_BOTH, "abc")), std::string(""));
	CHECK_EQ(bytes(String("abc").trim(String::TRIM_START, "x")), std::string("abc"));
	CHECK_EQ(bytes(String("abc").trim(String::TRIM_END, "x")), std::string("abc"));

	String::Body cached("x");
	CHECK_EQ(cached.length(), 1u);
	cached.append_know_length("yz", 2);
	CHECK_EQ(bytes(cached), std::string("xyz"));
	CHECK_EQ(cached.length(), 3u);
	CHECK_STREQ(cached.cstr(), "xyz");
	cached.clear();
	CHECK_EQ(cached.length(), 0u);
	cached<<"q";
	CHECK_EQ(bytes(cached), std::string("q"));

	XMLByte in_bytes[]={ 'a', 'b' };
	XMLByte out_bytes[2]={ 0, 0 };
	change_case_UTF8(in_bytes, 2, out_bytes, 2, UTF8CaseToUpper);
	CHECK_EQ(out_bytes[0], 'A');
	CHECK_EQ(out_bytes[1], 'B');
	XMLByte tiny[1]={ 0 };
	change_case_UTF8(in_bytes, 2, tiny, 1, UTF8CaseToUpper);
	CHECK_EQ(tiny[0], 'A'); // цикл останавливается на outEnd, хвост не меняется
	Charset::UTF8CaseTable::Rec custom_records[]={{0x61, 0x41}, {0x62, 0x42}};
	Charset::UTF8CaseTable custom_table={2, custom_records};
	XMLByte custom_in[]={'a', 'b', 'c'};
	XMLByte custom_out[3]={0, 0, 0};
	change_case_UTF8(custom_in, 3, custom_out, 3, custom_table);
	CHECK_EQ(std::string((const char*)custom_out, 3), std::string("ABc"));

	String escaped_src("a<b>");
	CHECK_EQ(bytes(escaped_src.escape(utf8)), bytes(Charset::escape(escaped_src, utf8)));
	CHECK_EQ(bytes(String().escape(utf8)), std::string(""));
}

static void test_languages_invariants() {
	String::Languages empty_langs;
	CHECK(empty_langs.invariant(0));
	CHECK(!empty_langs.invariant(1));
	CHECK_EQ(empty_langs.count(), 0u);
	CHECK(empty_langs.visualize()==0);

	String::Languages simple(String::L_HTML);
	CHECK(simple.invariant(0));
	CHECK(simple.invariant(7));
	CHECK_EQ(simple.count(), 1u);
	CHECK(simple.opt.lang==String::L_HTML);
	CHECK(simple.check_lang(String::L_HTML, 0, 1));
	CHECK(simple.check_lang(String::L_HTML, 100, 1));
	CHECK(!simple.check_lang(String::L_AS_IS, 0, 1));
	CHECK(simple.check_lang(String::L_UNSPECIFIED, 0, 1));
	CHECK(simple.visualize()==0);

	String mixed("ab", String::L_CLEAN);
	CHECK_EQ(visible_langs(mixed), std::string("00"));
	CHECK(!mixed.is_not_just_lang());
	CHECK_EQ(mixed.just_lang(), String::L_CLEAN);
	CHECK(mixed.check_lang(String::L_HTML, 0, 2));
	mixed.append(String("cd", String::L_TAINTED), String::L_HTML);
	CHECK_EQ(visible_langs(mixed), std::string("00HH"));
	CHECK(mixed.is_not_just_lang());
	CHECK(mixed.check_lang(String::L_HTML, 0, 4));
	CHECK(mixed.check_lang(String::L_CLEAN, 0, 2));
	CHECK(!mixed.check_lang(String::L_CLEAN, 0, 3));
	CHECK(!mixed.check_lang(String::L_AS_IS, 2, 2));
	mixed.append(String("<x>", String::L_TAINTED), String::L_JSON, true);
	CHECK_EQ(bytes(mixed), std::string("abcd<x>"));
	CHECK_EQ(visible_langs(mixed), std::string("00HHSSS"));
	CHECK(mixed.check_lang(String::L_JSON, 4, 3));
	CHECK(!mixed.check_lang(String::L_HTML, 4, 3));

	String opt_clean("a ", String::L_CLEAN);
	String opt_tainted("b ", String::L_TAINTED);
	String opt_html("c", String::L_HTML);
	String opt_dest;
	opt_clean.append_to(opt_dest, static_cast<String::Language>(String::L_HTML|String::L_OPTIMIZE_BIT));
	opt_tainted.append_to(opt_dest, static_cast<String::Language>(String::L_HTML|String::L_OPTIMIZE_BIT));
	opt_html.append_to(opt_dest, static_cast<String::Language>(String::L_HTML|String::L_OPTIMIZE_BIT));
	CHECK_EQ(bytes(opt_dest), std::string("a b c"));
	CHECK_EQ(visible_langs(opt_dest), std::string("\xB0\xB0\xC8\xC8H", 5));

	String mixed_src("x", String::L_CLEAN);
	mixed_src.append(String("y", String::L_HTML), String::L_AS_IS);
	mixed_src<<String("z", String::L_TAINTED);
	String optimized;
	mixed_src.append_to(optimized, static_cast<String::Language>(String::L_JSON|String::L_OPTIMIZE_BIT));
	CHECK_EQ(bytes(optimized), std::string("xyz"));
	CHECK_EQ(visible_langs(optimized), std::string("\xB0H\xD3", 3));

	String forced_dest;
	mixed_src.append_to(forced_dest, String::L_AS_IS, true);
	CHECK_EQ(bytes(forced_dest), std::string("xyz"));
	CHECK_EQ(visible_langs(forced_dest), std::string("AAA"));

	String optimized_lang("x", static_cast<String::Language>(String::L_HTML|String::L_OPTIMIZE_BIT));
	CHECK(optimized_lang.check_lang(String::L_HTML, 0, 1));
	CHECK(!optimized_lang.check_lang(String::L_AS_IS, 0, 1));

	CHECK_EQ(visible_langs(String()), std::string(""));
	CHECK_EQ(visible_langs(String("", String::L_TAINTED)), std::string(""));

	// Каждое принимаемое имя языка назначается смешанной строке и проверяется.
	for(size_t i=0; i<accepted_language_names_count; i++) {
		String::Language lang=String::name2lang(String(accepted_language_names[i]));
		CHECK(lang!=0);
		String::Languages one(lang);
		CHECK(one.invariant(0));
		CHECK(one.invariant(5));
		CHECK_EQ(one.count(), 1u);
		CHECK(one.check_lang(lang, 0, 1));
		String tainted("abc", String::L_TAINTED);
		String dest("x", String::L_CLEAN);
		tainted.append_to(dest, lang);
		CHECK_EQ(bytes(dest), std::string("xabc"));
		CHECK_EQ(visible_langs(dest).size(), dest.length());
		CHECK(dest.check_lang(lang, 1, 3));
		CHECK(tainted.check_lang(String::L_TAINTED, 0, 3));
		CHECK_EQ(visible_langs(tainted), std::string("TTT"));
		String optimized("q", static_cast<String::Language>(lang|String::L_OPTIMIZE_BIT));
		CHECK_EQ(optimized.just_lang(), static_cast<String::Language>(lang|String::L_OPTIMIZE_BIT));
		CHECK(optimized.check_lang(lang, 0, 1));
		String empty_tainted("", String::L_TAINTED);
		String untouched;
		empty_tainted.append_to(untouched, lang);
		CHECK(untouched.is_empty());
	}

	// Внутренний язык cookie участвует в Languages/append_to/check_lang отдельно.
	String::Languages cookie_lang(String::L_HTTP_COOKIE);
	CHECK(cookie_lang.invariant(0));
	CHECK_EQ(cookie_lang.count(), 1u);
	CHECK(cookie_lang.check_lang(String::L_HTTP_COOKIE, 0, 1));
	String cookie_src("abc", String::L_TAINTED);
	String cookie_dest("x", String::L_CLEAN);
	cookie_src.append_to(cookie_dest, String::L_HTTP_COOKIE);
	CHECK_EQ(bytes(cookie_dest), std::string("xabc"));
	CHECK_EQ(visible_langs(cookie_dest), std::string("0CCC"));
	CHECK(cookie_dest.check_lang(String::L_HTTP_COOKIE, 1, 3));
	CHECK(!cookie_dest.check_lang(String::L_AS_IS, 1, 3));
	String cookie_optimized("q", static_cast<String::Language>(String::L_HTTP_COOKIE|String::L_OPTIMIZE_BIT));
	CHECK(cookie_optimized.check_lang(String::L_HTTP_COOKIE, 0, 1));
	CHECK(!cookie_optimized.check_lang(String::L_AS_IS, 0, 1));
}

static String make_mixed_string() {
	String result("ab", String::L_CLEAN);
	result.append(String("cd", String::L_HTML), String::L_AS_IS);
	result.append(String("ef", String::L_TAINTED), String::L_JSON);
	return result;
}

static void test_language_operations() {
	String mixed=make_mixed_string();
	CHECK_EQ(bytes(mixed), std::string("abcdef"));
	CHECK_EQ(visible_langs(mixed), std::string("00HHSS"));
	CHECK_EQ(bytes(mixed.mid(1, 5)), std::string("bcde"));
	CHECK_EQ(visible_langs(mixed.mid(1, 5)), std::string("0HHS"));
	CHECK_EQ(mixed.pos(String("cd"), 0, String::L_HTML), 2u);
	CHECK_EQ(mixed.pos(String("cd"), 0, String::L_CLEAN), STRING_NOT_FOUND);
	CHECK_EQ(mixed.pos(String("ef"), 0, String::L_JSON), 4u);
	CHECK_EQ(mixed.pos(String("ef"), 0, String::L_HTML), STRING_NOT_FOUND);
	CHECK_EQ(mixed.pos(String("cd"), 0, String::L_HTML), 2u);
	CHECK_EQ(mixed.pos(String::Body("zz"), 0, String::L_HTML), STRING_NOT_FOUND);

	Charset& utf8=pa_charsets.get_direct("UTF-8");
	CHECK_EQ(bytes(mixed.mid(utf8, 1, 5)), std::string("bcde"));
	CHECK_EQ(visible_langs(mixed.mid(utf8, 1, 5)), std::string("0HHS"));

	String mixed_utf8("аб", String::L_CLEAN);
	mixed_utf8.append(String("вг", String::L_HTML), String::L_AS_IS);
	CHECK_EQ(visible_langs(mixed_utf8), std::string("0000HHHH"));
	CHECK_EQ(mixed_utf8.pos(utf8, String("вг"), 0), 2u);
	CHECK_EQ(mixed_utf8.pos(utf8, String("вг"), 1, String::L_HTML), 2u);
	CHECK_EQ(mixed_utf8.pos(utf8, String("вг"), 0, String::L_CLEAN), STRING_NOT_FOUND);
	CHECK_EQ(mixed_utf8.pos(utf8, String("zz"), 0), STRING_NOT_FOUND);

	String trim_mixed("  ab", String::L_CLEAN);
	trim_mixed.append(String("cd  ", String::L_TAINTED), String::L_HTML);
	CHECK_EQ(bytes(trim_mixed.trim()), std::string("abcd"));
	CHECK_EQ(visible_langs(trim_mixed.trim()), std::string("00HH"));

	// split сохраняет языки фрагментов и учитывает фильтр языка.
	String split_src("ab,", String::L_CLEAN);
	split_src.append(String("cd,", String::L_HTML), String::L_AS_IS);
	split_src.append(String("ef", String::L_TAINTED), String::L_JSON);
	ArrayString pieces;
	split_src.split(pieces, 0, ",");
	CHECK_EQ(pieces.count(), 3u);
	if(pieces.count()==3) {
		CHECK_EQ(bytes(*pieces.get(0)), std::string("ab"));
		CHECK_EQ(visible_langs(*pieces.get(0)), std::string("00"));
		CHECK_EQ(bytes(*pieces.get(1)), std::string("cd"));
		CHECK_EQ(visible_langs(*pieces.get(1)), std::string("HH"));
		CHECK_EQ(bytes(*pieces.get(2)), std::string("ef"));
		CHECK_EQ(visible_langs(*pieces.get(2)), std::string("SS"));
	}
	ArrayString string_delim_pieces;
	split_src.split(string_delim_pieces, 0, String(","));
	CHECK_EQ(string_delim_pieces.count(), 3u);
	ArrayString filtered_pieces;
	split_src.split(filtered_pieces, 0, String(","), String::L_HTML);
	CHECK_EQ(filtered_pieces.count(), 3u);

	String filter_src("a,", String::L_CLEAN);
	filter_src.append(String("b,c", String::L_HTML), String::L_AS_IS);
	ArrayString all_parts;
	filter_src.split(all_parts, 0, String(","));
	CHECK_EQ(all_parts.count(), 3u);
	ArrayString clean_parts;
	filter_src.split(clean_parts, 0, String(","), String::L_CLEAN);
	CHECK_EQ(clean_parts.count(), 2u);
	if(clean_parts.count()==2) {
		CHECK_EQ(bytes(*clean_parts.get(0)), std::string("a"));
		CHECK_EQ(bytes(*clean_parts.get(1)), std::string("b,c"));
		CHECK_EQ(visible_langs(*clean_parts.get(0)), std::string("0"));
		CHECK_EQ(visible_langs(*clean_parts.get(1)), std::string("HHH"));
	}
	ArrayString html_parts;
	filter_src.split(html_parts, 0, String(","), String::L_HTML);
	CHECK_EQ(html_parts.count(), 3u);

	String abc_for_split("abc");
	ArrayString empty_delim_char;
	abc_for_split.split(empty_delim_char, 0, "");
	CHECK_EQ(empty_delim_char.count(), 1u);
	if(empty_delim_char.count()==1)
		CHECK_EQ(bytes(*empty_delim_char.get(0)), std::string("abc"));
	ArrayString empty_delim_string;
	abc_for_split.split(empty_delim_string, 0, String(""));
	CHECK_EQ(empty_delim_string.count(), 1u);
	if(empty_delim_string.count()==1)
		CHECK_EQ(bytes(*empty_delim_string.get(0)), std::string("abc"));

	String replace_src("ab,", String::L_CLEAN);
	replace_src.append(String("cd,", String::L_HTML), String::L_AS_IS);
	replace_src.append(String("ef", String::L_TAINTED), String::L_JSON);
	String comma(","), pipe("|");
	Dictionary replace_pipe(comma, pipe);
	const String& replaced=replace_src.replace(replace_pipe);
	CHECK_EQ(bytes(replaced), std::string("ab|cd|ef"));
	CHECK_EQ(visible_langs(replaced), std::string("000HH0SS"));
	String missing("missing"), x("x");
	CHECK_EQ(bytes(replace_src.replace(Dictionary(missing, x))), bytes(replace_src));
	String cd("cd"), empty_to("");
	Dictionary delete_cd(cd, empty_to);
	CHECK_EQ(bytes(replace_src.replace(delete_cd)), std::string("ab,,ef"));
	String empty_from("");
	Dictionary bad_dict(empty_from, x);
	CHECK_EQ(bad_dict.count(), 0u);

	String case_src("привет", String::L_CLEAN);
	case_src.append(String(" мир", String::L_TAINTED), String::L_HTML);
	std::string before_langs=visible_langs(case_src);
	String& upper=case_src.change_case(utf8, String::CC_UPPER);
	CHECK_EQ(bytes(upper), std::string("ПРИВЕТ МИР"));
	CHECK_EQ(visible_langs(upper), before_langs);
	String& lower=upper.change_case(utf8, String::CC_LOWER);
	CHECK_EQ(bytes(lower), std::string("привет мир"));
	CHECK_EQ(visible_langs(lower), before_langs);

	Charset& win1251=pa_charsets.get_direct("WINDOWS-1251");
	String cyr_lower("привет", String::L_CLEAN);
	String& cyr_lower_1251=Charset::transcode(cyr_lower, utf8, win1251);
	String cyr_upper_1251=cyr_lower_1251.change_case(win1251, String::CC_UPPER);
	CHECK_EQ(bytes(Charset::transcode(cyr_upper_1251, win1251, utf8)), std::string("ПРИВЕТ"));
	String cyr_lower_again=cyr_upper_1251.change_case(win1251, String::CC_LOWER);
	CHECK_EQ(bytes(Charset::transcode(cyr_lower_again, win1251, utf8)), std::string("привет"));
	CHECK(bytes(String().change_case(utf8, String::CC_UPPER)).empty());
	CHECK(bytes(String().change_case(win1251, String::CC_LOWER)).empty());

	String changed=String("a-b-c").change_char('-', '+');
	CHECK_EQ(bytes(changed), std::string("a+b+c"));

	String serialized_src=make_mixed_string();
	serialized_src.append(String("Привет", String::L_TAINTED), String::L_HTML);
	String::Cm packed=serialized_src.serialize(0);
	CHECK(packed.length>0);
	String restored;
	CHECK(restored.deserialize(0, packed.str, packed.length));
	CHECK_EQ(bytes(restored), bytes(serialized_src));
	CHECK_EQ(visible_langs(restored), visible_langs(serialized_src));
	String truncated;
	CHECK(!truncated.deserialize(0, packed.str, packed.length-1));
	String too_short;
	CHECK(!too_short.deserialize(0, packed.str, 0));
	CHECK(!too_short.deserialize(packed.length, packed.str, packed.length));
	std::string bad_terminator(packed.str, packed.length);
	bad_terminator[sizeof(size_t)+serialized_src.length()]='X';
	String bad_terminated;
	CHECK(!bad_terminated.deserialize(0, &bad_terminator[0], bad_terminator.size()));
}

static void test_cord_extended() {
	// Кэш коротких строк включает длину 15 и не выходит за границы кэша.
	for(size_t i=1; i<=15; i++) {
		CORD first=CORD_chars('a', i);
		CORD second=CORD_chars('a', i);
		CHECK(CORD_IS_STRING(first));
		CHECK_EQ(first, second);
		CHECK_EQ(CORD_len(first), i);
		for(size_t k=0; k<i; k++)
			CHECK_EQ(CORD_fetch(first, k), 'a');
	}
	String long_chars(String::Body(CORD_chars('b', 20)), String::L_CLEAN);
	CHECK_EQ(bytes(long_chars), repeat_char('b', 20));

	// Плоские строки с байтами заголовка CORD остаются обычными данными.
	static const char header1[]={ 'x', 0x01, 'y', 0 };
	static const char header3[]={ 'x', 0x03, 'y', 0 };
	static const char starts1[]={ 0x01, 0x01, 'y', 0 };
	static const char starts3[]={ 0x03, 0x01, 'y', 0 };
	CORD flat1=CORD_from_char_star(header1);
	CORD flat3=CORD_from_char_star(header3);
	CORD starts1_cord=CORD_from_char_star(starts1);
	CORD starts3_cord=CORD_from_char_star(starts3);
	CORD_concatenation_protect(CORD_EMPTY);
	CORD_concatenation_protect(flat1);
	CORD_concatenation_protect(flat3);
	CORD_concatenation_protect(starts1_cord);
	CORD_concatenation_protect(starts3_cord);
	CHECK_EQ(std::string((const char*)flat1), std::string(header1));
	CHECK_EQ(std::string((const char*)flat3), std::string(header3));
	CHECK_EQ(std::string((const char*)starts1_cord), std::string(starts1));
	CHECK_EQ(std::string((const char*)starts3_cord), std::string(starts3));
	CORD unconverted=CORD_from_char_star(header1);
	CORD empty_cat=CORD_cat(CORD_EMPTY, unconverted);
	CHECK_EQ(std::string((const char*)unconverted), std::string(header1));
	CHECK_EQ(std::string((const char*)empty_cat), std::string(header1));

	// Настоящие узлы конкатенации защищаются, их содержимое не меняется.
	std::string left40=repeat_char('a', 40), right40=repeat_char('b', 40);
	CORD cat40=CORD_cat(CORD_from_char_star(left40.c_str()), CORD_from_char_star(right40.c_str()));
	CHECK(!CORD_IS_STRING(cat40));
	CHECK_EQ(CORD_len(cat40), 80u);
	CHECK_EQ(cat40[1], 1);
	CORD_concatenation_protect(cat40);
	CHECK_EQ(std::string(CORD_to_const_char_star(cat40, CORD_len(cat40))), left40+right40);
	CHECK_EQ(cat40[1], 3);
	CORD appended=CORD_cat(cat40, CORD_from_char_star("!"));
	CHECK_EQ(std::string(CORD_to_const_char_star(cat40, CORD_len(cat40))), left40+right40);
	CHECK_EQ(std::string(CORD_to_const_char_star(appended, CORD_len(appended))), left40+right40+"!");

	// CORD_to_char_star работает с плоскими, составными, substr- и fn-CORD.
	CORD flat=CORD_from_char_star("hello");
	CHECK_STREQ(CORD_to_const_char_star(flat, 0), "hello");
	char* copy=CORD_to_char_star(flat, 3);
	CHECK_STREQ(copy, "hel");
	CHECK_EQ(copy[3], '\0');
	char* full=CORD_to_char_star(flat, 0);
	CHECK_STREQ(full, "hello");
	CORD sub=CORD_substr(CORD_from_char_star("0123456789"), 3, 4, 0);
	CHECK_STREQ(CORD_to_char_star(sub, 0), "3456");
	std::string fn_source("function");
	CORD fn=CORD_from_fn(cord_char, &fn_source, fn_source.size());
	CHECK_STREQ(CORD_to_char_star(fn, 0), "function");
	CHECK_STREQ(CORD_to_char_star(fn, 4), "func");
	CHECK_STREQ(CORD_to_const_char_star(0, 0), "");

	// Прямые CORD_batched_fill_proc/CORD_fill_proc и CORD_fill_buf: точное копирование,
	// обрезка, пустой вход и нулевой или исчерпанный лимит.
	char buffer[16];
	memset(buffer, '?', sizeof(buffer));
	Cord_fill_data fill={6, 0, buffer};
	CHECK_EQ(CORD_batched_fill_proc("abcdef", &fill), 1);
	CHECK_EQ(fill.count, 6u);
	CHECK_EQ(std::string(buffer, 6), std::string("abcdef"));

	memset(buffer, '?', sizeof(buffer));
	fill={3, 0, buffer};
	CHECK_EQ(CORD_batched_fill_proc("abcdef", &fill), 1);
	CHECK_EQ(fill.count, 3u);
	CHECK_EQ(std::string(buffer, 3), std::string("abc"));
	CHECK_EQ(buffer[3], '?');

	memset(buffer, '?', sizeof(buffer));
	fill={6, 0, buffer};
	CHECK_EQ(CORD_batched_fill_proc("", &fill), 0);
	CHECK_EQ(fill.count, 0u);

	memset(buffer, '?', sizeof(buffer));
	fill={6, 0, buffer};
	CHECK_EQ(CORD_batched_fill_proc("abc", &fill), 0);
	CHECK_EQ(fill.count, 3u);
	CHECK_EQ(std::string(buffer, 4), std::string("abc\0", 4));

	memset(buffer, '?', sizeof(buffer));
	fill={3, 0, buffer};
	CHECK_EQ(CORD_batched_fill_proc("abc", &fill), 1);
	CHECK_EQ(fill.count, 3u);
	CHECK_EQ(std::string(buffer, 4), std::string("abc?"));

	memset(buffer, '?', sizeof(buffer));
	fill={0, 0, buffer};
	CHECK_EQ(CORD_batched_fill_proc("abcdef", &fill), 1);
	CHECK_EQ(fill.count, 0u);
	CHECK_EQ(buffer[0], '?');

	memset(buffer, '?', sizeof(buffer));
	fill={0, 0, buffer};
	CHECK_EQ(CORD_batched_fill_proc("", &fill), 1);
	CHECK_EQ(fill.count, 0u);
	CHECK_EQ(buffer[0], '?');

	memset(buffer, '?', sizeof(buffer));
	fill={3, 3, buffer};
	CHECK_EQ(CORD_batched_fill_proc("abcdef", &fill), 1);
	CHECK_EQ(fill.count, 3u);
	CHECK_EQ(buffer[0], '?');
	CHECK_EQ(buffer[3], '?');

	memset(buffer, '?', sizeof(buffer));
	fill={0, 0, nullptr};
	CHECK_EQ(CORD_batched_fill_proc(nullptr, &fill), 1);
	CHECK_EQ(fill.count, 0u);
	fill={0, 0, nullptr};
	CHECK_EQ(CORD_fill_proc('a', &fill), 1);
	CHECK_EQ(fill.count, 0u);

	memset(buffer, '?', sizeof(buffer));
	fill={0, 0, buffer};
	CHECK_EQ(CORD_fill_proc('a', &fill), 1);
	CHECK_EQ(fill.count, 0u);
	CHECK_EQ(buffer[0], '?');

	memset(buffer, '?', sizeof(buffer));
	fill={3, 0, buffer};
	CHECK_EQ(CORD_fill_proc('a', &fill), 0);
	CHECK_EQ(CORD_fill_proc('b', &fill), 0);
	CHECK_EQ(CORD_fill_proc('c', &fill), 1);
	CHECK_EQ(fill.count, 3u);
	CHECK_EQ(buffer[3], '?');
	CHECK_EQ(CORD_fill_proc('d', &fill), 1);
	CHECK_EQ(fill.count, 3u);
	CHECK_EQ(buffer[3], '?');

	memset(buffer, '?', sizeof(buffer));
	fill={1, 1, buffer};
	CHECK_EQ(CORD_fill_proc('a', &fill), 1);
	CHECK_EQ(fill.count, 1u);
	CHECK_EQ(buffer[0], '?');

	char zero_buffer[4]={'?', '?', '?', '?'};
	CORD_fill_buf(fn, 0, 0, zero_buffer);
	CHECK_EQ(std::string(zero_buffer, 4), std::string("????"));
	CORD_fill_buf(flat, 0, 0, zero_buffer);
	CHECK_EQ(std::string(zero_buffer, 4), std::string("????"));

	// Границы CORD_str и поиск через границы узлов.
	CORD abc=CORD_from_char_star("abc");
	CORD def=CORD_from_char_star("def");
	CORD rope=CORD_cat(abc, def);
	CORD needle=CORD_from_char_star("cde");
	CHECK_EQ(CORD_str(rope, 0, needle, 6), 2u);
	CHECK_EQ(CORD_str(rope, 0, CORD_from_char_star("def"), 5), CORD_NOT_FOUND);
	CHECK_EQ(CORD_str(rope, 2, CORD_from_char_star("ef"), 6), 4u);
	CHECK_EQ(CORD_str(rope, 6, CORD_from_char_star("x"), 6), CORD_NOT_FOUND);
	CHECK_EQ(CORD_str(rope, 7, CORD_from_char_star("x"), 6), CORD_NOT_FOUND);
	CHECK_EQ(CORD_str(rope, 10, CORD_EMPTY, 6), 10u);
	CHECK_EQ(CORD_str(rope, 0, CORD_from_char_star(""), 6), 0u);
	CHECK_EQ(CORD_str(flat, 0, CORD_from_char_star("ll"), 5), 2u);
	CHECK_EQ(CORD_str(flat, 0, CORD_from_char_star("lo"), 4), CORD_NOT_FOUND);
	CHECK_EQ(CORD_str(CORD_cat(starts1_cord, def), 0, CORD_from_char_star("yde"), 6), 2u);
	CHECK_EQ(CORD_str(CORD_from_fn(cord_char, &fn_source, 3), 0, CORD_from_char_star("n"), 3), 2u);

	CHECK_EQ(CORD_ncmp(rope, 2, CORD_from_char_star("cde"), 0, 3), 0);
	CHECK(CORD_cmp(abc, def)<0);
	CHECK(CORD_cmp(abc, abc)==0);

	// Детерминированные случайные rope-структуры.
	uint32_t seed=0x12345678u;
	std::vector<std::string> chunks;
	for(size_t i=0; i<8; i++) {
		std::string chunk;
		for(size_t k=0; k<=i; k++) {
			seed=seed*1664525u+1013904223u;
			chunk.push_back((char)('a'+(seed>>24)%26));
		}
		chunks.push_back(chunk);
	}
	for(int round=0; round<80; round++) {
		std::string expected;
		CORD rope_part=CORD_EMPTY;
		for(size_t i=0; i<chunks.size(); i++) {
			seed=seed*1664525u+1013904223u;
			if((seed>>28)%3==0)
				continue;
			expected+=chunks[i];
			if(!rope_part)
				rope_part=CORD_from_char_star(chunks[i].c_str());
			else
				rope_part=CORD_cat(rope_part, CORD_from_char_star(chunks[i].c_str()));
		}
		CHECK_EQ(CORD_len(rope_part), expected.size());
		if(!expected.empty()) {
			CORD mid=CORD_substr(rope_part, 1, expected.size()>3 ? expected.size()-2 : expected.size()-1, CORD_len(rope_part));
			std::string expected_mid=expected.substr(1, expected.size()>3 ? expected.size()-2 : expected.size()-1);
			CHECK_EQ(std::string(CORD_to_const_char_star(mid, CORD_len(mid))), expected_mid);
			CHECK_STREQ(CORD_to_char_star(rope_part, 0), expected.c_str());
			std::string needle=expected.substr(expected.size()/2, std::min<size_t>(2, expected.size()-expected.size()/2));
			if(!needle.empty())
				CHECK_EQ(CORD_str(rope_part, 0, CORD_from_char_star(needle.c_str()), CORD_len(rope_part)), expected.find(needle));
		}
	}
}

static bool valid_percent_output(const std::string& s, bool allow_question_mark) {
	const char* safe=allow_question_mark ? "*@-_+./?" : "*@-_+./";
	for(size_t i=0; i<s.size(); i++) {
		unsigned char c=(unsigned char)s[i];
		if(c=='%') {
			if(i+2<s.size() && std::isxdigit((unsigned char)s[i+1]) && std::isxdigit((unsigned char)s[i+2])) {
				i+=2;
				continue;
			}
			if(i+5<s.size() && s[i+1]=='u'
				&& std::isxdigit((unsigned char)s[i+2]) && std::isxdigit((unsigned char)s[i+3])
				&& std::isxdigit((unsigned char)s[i+4]) && std::isxdigit((unsigned char)s[i+5])) {
				i+=5;
				continue;
			}
			return false;
		}
		if(c>127 || !(pa_isalnum(c) || std::strchr(safe, c)))
			return false;
	}
	return true;
}

static void test_charset_extended() {
	Charset& utf8=pa_charsets.get_direct("UTF-8");
	Charset& latin1=pa_charsets.get_direct("ISO-8859-1");
	Charset& win1251=pa_charsets.get_direct("WINDOWS-1251");
	Request_charsets cs(utf8, utf8, utf8);

	static const char* configs[]={
		"cp866", "koi8-r", "koi8-u", "windows-1250", "windows-1251",
		"windows-1254", "windows-1257", "x-mac-cyrillic"
	};
	for(size_t i=0; i<sizeof(configs)/sizeof(configs[0]); i++)
		load_config_charset(cs, configs[i]);

	CHECK(pa_charsets.get_if_exists("UTF-8")==&utf8);
	CHECK(pa_charsets.get_if_exists("ISO-8859-1")==&latin1);
	CHECK(pa_charsets.get_if_exists("no-such")==0);
	CHECK_EQ(std::string(pa_charsets.get_direct("US-ASCII").NAME().cstr()), std::string("ISO-8859-1"));
	try {
		pa_charsets.get_direct("NO-SUCH");
		CHECK(false);
	} catch(const Exception& e) {
		CHECK_STREQ(e.comment(), "unknown charset");
		CHECK_STREQ(e.type(), PARSER_RUNTIME);
		CHECK(e.problem_source()!=0);
	}

	// Все настроенные charset-ы обратимо переводят ASCII и ожидаемую кириллицу.
	for(size_t i=0; i<sizeof(configs)/sizeof(configs[0]); i++) {
		Charset& charset=pa_charsets.get(String::Body(configs[i]));
		std::string ascii="Hello, 123!";
		String::C utf8_ascii(ascii.data(), ascii.size());
		String::C encoded=Charset::transcode(utf8_ascii, utf8, charset);
		CHECK_EQ(std::string(encoded.str, encoded.length), ascii);
		String::C back=Charset::transcode(encoded, charset, utf8);
		CHECK_EQ(std::string(back.str, back.length), ascii);
		bool cyrillic=!strcmp(configs[i], "cp866") || !strcmp(configs[i], "koi8-r")
			|| !strcmp(configs[i], "koi8-u") || !strcmp(configs[i], "windows-1251")
			|| !strcmp(configs[i], "x-mac-cyrillic");
		if(cyrillic) {
			std::string privet="Привет";
			String::C source(privet.data(), privet.size());
			String::C enc=Charset::transcode(source, utf8, charset);
			CHECK_EQ(enc.length, 6u);
			String::C dec=Charset::transcode(enc, charset, utf8);
			CHECK_EQ(std::string(dec.str, dec.length), privet);
		}
	}

	// Байты 1–255 каждого однобайтного charset-а переводятся детерминированно;
	// NUL проверяется в test_nul_contract.
	std::string all_bytes;
	for(int b=1; b<256; b++)
		all_bytes.push_back((char)b);
	for(size_t i=0; i<sizeof(configs)/sizeof(configs[0]); i++) {
		Charset& charset=pa_charsets.get(String::Body(configs[i]));
		String::C all_utf8=Charset::transcode(String::C(all_bytes.data(), all_bytes.size()), charset, utf8);
		CHECK(all_utf8.length>=all_bytes.size());
		String::C all_utf8_again=Charset::transcode(String::C(all_bytes.data(), all_bytes.size()), charset, utf8);
		CHECK_EQ(all_utf8.length, all_utf8_again.length);
		if(all_utf8.length==all_utf8_again.length)
			CHECK(std::memcmp(all_utf8.str, all_utf8_again.str, all_utf8.length)==0);
		std::string sample="Привет <tag> 😀";
		String::C all_encoded=Charset::transcode(String::C(sample.data(), sample.size()), utf8, charset);
		CHECK(all_encoded.length>0);
		String::C all_decoded=Charset::transcode(all_encoded, charset, utf8);
		CHECK(all_decoded.length>0);
	}

	// Transcode невалидного UTF-8 детерминирован и не переполняет буфер.
	for(size_t i=0; i<sizeof(malformed_utf8)/sizeof(malformed_utf8[0]); i++) {
		String::C src(malformed_utf8[i].data(), malformed_utf8[i].size());
		String::C encoded=Charset::transcode(src, utf8, win1251);
		String::C encoded_again=Charset::transcode(src, utf8, win1251);
		CHECK_EQ(encoded.length, encoded_again.length);
		if(encoded.length==encoded_again.length)
			CHECK(std::memcmp(encoded.str, encoded_again.str, encoded.length)==0);
		String::C roundtrip=Charset::transcode(encoded, win1251, utf8);
		String::C roundtrip_again=Charset::transcode(encoded, win1251, utf8);
		CHECK_EQ(roundtrip.length, roundtrip_again.length);
		if(roundtrip.length==roundtrip_again.length)
			CHECK(std::memcmp(roundtrip.str, roundtrip_again.str, roundtrip.length)==0);
	}

	// Перегрузки transcode для String/ArrayString/HashStringBody и быстрый путь того же charset-а.
	String cyr("Привет", String::L_TAINTED);
	String& win=Charset::transcode(cyr, utf8, pa_charsets.get_direct("WINDOWS-1251"));
	CHECK_EQ(win.length(), 6u);
	CHECK_EQ(visible_langs(win), std::string("000000"));
	String& back=Charset::transcode(win, pa_charsets.get_direct("WINDOWS-1251"), utf8);
	CHECK_EQ(bytes(back), std::string("Привет"));
	String::Body cyr_body("Привет");
	CHECK_EQ(bytes(Charset::transcode(cyr_body, utf8, win1251)), bytes(win));
	CHECK_EQ(bytes(Charset::transcode(String::Body("abc"), utf8, utf8)), std::string("abc"));
	CHECK_EQ(bytes(Charset::transcode(String("abc"), utf8, utf8)), std::string("abc"));
	CHECK(bytes(Charset::transcode(String(""), utf8, win1251)).empty());
	CHECK_EQ(Charset::transcode(String::C("", 0), utf8, win1251).length, 0u);
	String* arr_first=new String("Привет", String::L_CLEAN);
	String* arr_second=new String("abc", String::L_CLEAN);
	ArrayString arr;
	arr+=arr_first;
	arr+=arr_second;
	Charset::transcode(arr, utf8, win1251);
	CHECK_EQ(bytes(*arr.get(0)), bytes(win));
	CHECK_EQ(bytes(*arr.get(1)), std::string("abc"));
	Charset::transcode(arr, win1251, utf8);
	CHECK_EQ(bytes(*arr.get(0)), std::string("Привет"));
	HashStringString map;
	map.put(String::Body("key"), String::Body("Привет"));
	Charset::transcode(map, utf8, win1251);
	CHECK_EQ(bytes(map.get(String::Body("key"))), bytes(win));
	Charset::transcode(map, win1251, utf8);
	CHECK_EQ(bytes(map.get(String::Body("key"))), std::string("Привет"));

	// Кодирование UTF-16 и определение BOM.
	String::C one("A", 1);
	String::C utf16=Charsets::encodeUTF16(one);
	CHECK_EQ(utf16.length, 2u);
	CHECK_EQ(utf16.str[0], 'A');
	CHECK_EQ(utf16.str[1], '\0');
	std::string privet="Привет";
	String::C cyr16=Charsets::encodeUTF16(String::C(privet.data(), privet.size()));
	CHECK_EQ(cyr16.length, 12u);
	CHECK_EQ(cyr16.str[0], 0x1F); // U+041F в little endian
	CHECK_EQ(cyr16.str[1], 0x04);

	char bom8[]={ (char)0xEF, (char)0xBB, (char)0xBF, 'a', 0 };
	char* bom8_ptr=bom8;
	size_t bom8_len=4;
	CHECK(Charsets::checkBOM(bom8_ptr, bom8_len, 0)==&utf8);
	CHECK_EQ(bom8_len, 1u);
	CHECK_STREQ(bom8_ptr, "a");
	char bom16[]={ (char)0xFF, (char)0xFE, 'A', 0, 0, 0 };
	char* bom16_ptr=bom16;
	size_t bom16_len=4;
	Charset* detected=Charsets::checkBOM(bom16_ptr, bom16_len, 0);
	CHECK(detected==&utf8);
	CHECK_EQ(bom16_len, 1u);
	CHECK_STREQ(bom16_ptr, "A");
	char plain[]={ 'a', 'b', 0 };
	char* plain_ptr=plain;
	size_t plain_len=2;
	CHECK(Charsets::checkBOM(plain_ptr, plain_len, &latin1)==&latin1);
	CHECK_EQ(plain_len, 2u);
	CHECK_STREQ(plain_ptr, "ab");

	// Порядок сравнения UTF-8 с кириллицей и правилами sort_after.
	CHECK_EQ(Charset::strcmp_utf8("", ""), 0);
	CHECK(Charset::strcmp_utf8("a", "b")<0);
	CHECK(Charset::strcmp_utf8("А", "Б")<0);
	CHECK(Charset::strcmp_utf8("Е", "Ё")<0);
	CHECK(Charset::strcmp_utf8("ё", "ж")<0);
	CHECK(Charset::strcmp_utf8("abc", "abc")==0);
	CHECK(Charset::strcmp_utf8(String("А"), String("Б"), utf8)<0);
	String win_a("А", String::L_CLEAN);
	String win_b("Б", String::L_CLEAN);
	String win_a_enc=Charset::transcode(win_a, utf8, win1251);
	String win_b_enc=Charset::transcode(win_b, utf8, win1251);
	CHECK(Charset::strcmp_utf8(win_a_enc, win_b_enc, win1251)<0);

	// store_Char для UTF-8 и однобайтных charset-ов.
	XMLByte stored[32];
	XMLByte* store_ptr=stored;
	utf8.store_Char(store_ptr, 'A', '?');
	utf8.store_Char(store_ptr, 0x041F, '?');
	utf8.store_Char(store_ptr, 0, '?');
	CHECK_EQ(static_cast<size_t>(store_ptr-stored), 4u);
	CHECK_EQ(stored[0], 'A');
	CHECK_EQ(stored[1], 0xD0);
	CHECK_EQ(stored[2], 0x9F);
	CHECK_EQ(stored[3], '?');
	store_ptr=stored;
	latin1.store_Char(store_ptr, 0xE9, '?');
	latin1.store_Char(store_ptr, 0x041F, '?');
	CHECK_EQ(static_cast<size_t>(store_ptr-stored), 2u);
	CHECK_EQ(stored[0], 0xE9);
	CHECK_EQ(stored[1], '?');

	// Свойства Charset::escape/escape_JSON на всех байтах и невалидном входе.
	for(int source_kind=0; source_kind<2; source_kind++) {
		Charset& source_charset=source_kind ? pa_charsets.get_direct("WINDOWS-1251") : utf8;
		for(int byte=0; byte<256; byte++) {
			std::string input("A", 1);
			input.push_back((char)byte);
			input.push_back('B');
			String::C source(input.data(), input.size());
			String::C escaped=Charset::escape(source, source_charset);
			CHECK(valid_percent_output(std::string(escaped.str, escaped.length), byte==0));
			CHECK_EQ(Charset::calc_escaped_length(source, source_charset), escaped.length);
			String::C json=Charset::escape_JSON(source, source_charset);
			CHECK(valid_json_string(std::string(json.str, json.length)));
			CHECK_EQ(Charset::calc_JSON_escaped_length(source, source_charset), json.length);
		}
	}

	// Malformed, legacy и обрезанный UTF-8 проверяются для UTF-8 и однобайтного charset-а.
	Charset& source_charset=pa_charsets.get_direct("WINDOWS-1251");
	Charset* sources[]={ &utf8, &source_charset };
	for(size_t i=0; i<sizeof(malformed_utf8)/sizeof(malformed_utf8[0]); i++) {
		try {
			String::C source(malformed_utf8[i].data(), malformed_utf8[i].size());
			for(Charset* charset: sources) {
				String::C escaped=Charset::escape(source, *charset);
				CHECK(valid_percent_output(std::string(escaped.str, escaped.length)));
				CHECK_EQ(Charset::calc_escaped_length(source, *charset), escaped.length);
				String::C json=Charset::escape_JSON(source, *charset);
				CHECK(valid_json_string(std::string(json.str, json.length)));
				CHECK_EQ(Charset::calc_JSON_escaped_length(source, *charset), json.length);
			}
		} catch(const Exception& e) {
			CHECK(false);
		}
	}

	CHECK_EQ(bytes(Charset::escape(String("a<b&c>\"'"), utf8)), std::string("a%3Cb%26c%3E%22%27"));
	CHECK_EQ(bytes(Charset::escape_JSON(String("a\n\"\\/\t\r\b\f"), utf8)), std::string("a\\n\\\"\\\\\\/\\t\\r\\b\\f"));
	CHECK_EQ(bytes(Charset::escape(String("😀"), utf8)), std::string("%uD83D%uDE00"));
	CHECK_EQ(bytes(Charset::escape_JSON(String("😀"), utf8)), std::string("\\uD83D\\uDE00"));
	// calc_escaped_length/calc_JSON_escaped_length задают размер буфера ровно по
	// этим входам; проверяем совпадение расчётной и фактической длины.
	CHECK_EQ(bytes(Charset::escape(String("é"), utf8)), std::string("%u00E9"));
	CHECK_EQ(bytes(Charset::escape_JSON(String("é"), utf8)), std::string("\\u00E9"));
	CHECK_EQ(bytes(Charset::escape(String("€"), utf8)), std::string("%u20AC"));
	CHECK_EQ(bytes(Charset::escape_JSON(String("€"), utf8)), std::string("\\u20AC"));
	CHECK_EQ(bytes(Charset::escape(String("A\x01"), utf8)), std::string("A%01"));
	CHECK_EQ(bytes(Charset::escape_JSON(String("A\x01"), utf8)), std::string("A\\u0001"));
	String privet_for_escape("Привет");
	String& privet_win=Charset::transcode(privet_for_escape, utf8, win1251);
	String::C privet_win_c(privet_win.cstr(), privet_win.length());
	CHECK_EQ(Charset::escape(privet_win_c, win1251).length, 36u);
	CHECK_EQ(Charset::escape_JSON(privet_win_c, win1251).length, 36u);
	CHECK_EQ(bytes(Charset::escape(String(""), utf8)), std::string(""));
	CHECK_EQ(bytes(Charset::escape_JSON(String(""), utf8)), std::string(""));
	CHECK_EQ(bytes(Charset::escape(String::Body("a<b"), utf8)), std::string("a%3Cb"));
	CHECK_EQ(bytes(Charset::escape_JSON(String::Body("a<b"), utf8)), std::string("a<b"));
	CHECK_EQ(bytes(Charset::escape_JSON(String::Body(""), utf8)), std::string(""));
}

static void test_charset_calc_lengths() {
	Charset& utf8=pa_charsets.get_direct("UTF-8");
	Charset& win1251=pa_charsets.get_direct("WINDOWS-1251");
	static const char* utf8_samples[]={
		"", "ASCII", "é", "€", "😀", "A\x01", "Привет"
	};
	for(size_t i=0; i<sizeof(utf8_samples)/sizeof(utf8_samples[0]); i++) {
		std::string sample(utf8_samples[i]);
		String::C src(sample.data(), sample.size());
		size_t calc_escape=Charset::calc_escaped_length(src, utf8);
		String::C escaped=Charset::escape(src, utf8);
		CHECK_EQ(calc_escape, escaped.length);
		size_t calc_json=Charset::calc_JSON_escaped_length(src, utf8);
		String::C escaped_json=Charset::escape_JSON(src, utf8);
		CHECK_EQ(calc_json, escaped_json.length);
	}
	for(int byte=0; byte<256; byte++) {
		std::string sample(1, (char)byte);
		String::C src(sample.data(), sample.size());
		String::C escaped=Charset::escape(src, utf8);
		String::C escaped_json=Charset::escape_JSON(src, utf8);
		CHECK_EQ(Charset::calc_escaped_length(src, utf8), escaped.length);
		CHECK_EQ(Charset::calc_JSON_escaped_length(src, utf8), escaped_json.length);
	}
	std::string win_bytes;
	for(int byte=0; byte<256; byte++)
		win_bytes.push_back((char)byte);
	String::C win_src(win_bytes.data(), win_bytes.size());
	for(const char* name: single_byte_charsets) {
		Charset& charset=pa_charsets.get(String::Body(name));
		String::C escaped=Charset::escape(win_src, charset);
		String::C escaped_json=Charset::escape_JSON(win_src, charset);
		CHECK_EQ(Charset::calc_escaped_length(win_src, charset), escaped.length);
		CHECK_EQ(Charset::calc_JSON_escaped_length(win_src, charset), escaped_json.length);
	}
	{
		String::C escaped=Charset::escape(win_src, win1251);
		String::C escaped_json=Charset::escape_JSON(win_src, win1251);
		CHECK_EQ(Charset::calc_escaped_length(win_src, win1251), escaped.length);
		CHECK_EQ(Charset::calc_JSON_escaped_length(win_src, win1251), escaped_json.length);
	}

	static const std::string nul_inputs[]={
		std::string("\0AB", 3), std::string("A\0B", 3), std::string("AB\0", 3), std::string("\0", 1)
	};
	Charset* sources[]={ &utf8, &win1251 };
	for(Charset* source: sources)
		for(const std::string& input: nul_inputs) {
			String::C src(input.data(), input.size());
			std::string expected=replace_nul_with_question(input);
			String::C escaped=Charset::escape(src, *source);
			String::C escaped_json=Charset::escape_JSON(src, *source);
			CHECK_EQ(bytes(escaped), expected);
			CHECK_EQ(bytes(escaped_json), expected);
			CHECK_EQ(Charset::calc_escaped_length(src, *source), escaped.length);
			CHECK_EQ(Charset::calc_JSON_escaped_length(src, *source), escaped_json.length);
		}
}

static void test_security_oracle_extended() {
	Charset& utf8=pa_charsets.get_direct("UTF-8");
	Charset& win1251=pa_charsets.get_direct("WINDOWS-1251");
	Request_charsets cs(utf8, utf8, utf8);
	Request_charsets cs1251(utf8, win1251, utf8);

	Test_sql_environment sql;

	static const String::Language langs[]={
		String::L_HTML, String::L_XML, String::L_JSON, String::L_JS, String::L_URI,
		String::L_SQL, String::L_REGEX, String::L_PARSER_CODE, String::L_FILE_SPEC,
		String::L_HTTP_HEADER, String::L_MAIL_HEADER, String::L_HTTP_COOKIE, String::L_AS_IS
	};
	static const String::Language all_langs[]={
		String::L_HTML, String::L_XML, String::L_JSON, String::L_JS, String::L_URI,
		String::L_SQL, String::L_REGEX, String::L_PARSER_CODE, String::L_FILE_SPEC,
		String::L_HTTP_HEADER, String::L_MAIL_HEADER, String::L_HTTP_COOKIE, String::L_AS_IS,
		String::L_CLEAN,
		static_cast<String::Language>(String::L_HTML|String::L_OPTIMIZE_BIT),
		static_cast<String::Language>(String::L_XML|String::L_OPTIMIZE_BIT),
		static_cast<String::Language>(String::L_AS_IS|String::L_OPTIMIZE_BIT)
	};
	static const char dangerous[]="<>&\"'\\\n\r\t;@()[]{}:#";
	for(size_t l=0; l<sizeof(langs)/sizeof(langs[0]); l++) {
		String::Language lang=langs[l];
		std::string input(dangerous);
		SQL_Connection* connection=lang==String::L_SQL ? &sql.connection : 0;
		String source=make_cord_string(input, String::L_TAINTED);
		std::string out=bytes(source.cstr_to_string_body_untaint(lang, connection, &cs));
		CHECK(language_oracle_ok(lang, input, out));
	}

	// Все 256 байт во всех контекстах инъекций (NUL проверяется отдельно ниже).
	for(int byte=1; byte<=255; byte++) {
		std::string input;
		input.push_back('A');
		input.push_back((char)byte);
		input.push_back('B');
		for(size_t l=0; l<sizeof(all_langs)/sizeof(all_langs[0]); l++) {
			String::Language lang=all_langs[l];
			SQL_Connection* connection=lang==String::L_SQL ? &sql.connection : 0;
			String source=make_cord_string(input, String::L_TAINTED);
			std::string out=bytes(source.cstr_to_string_body_untaint(lang, connection, &cs));
			CHECK(language_oracle_ok(lang, input, out));
		}
	}

	// Невалидный UTF-8 в JS/JSON при UTF-8 source заменяется на U+FFFD;
	// HTML/XML и не-UTF-8 source не меняются.
	std::string ff_input("A\xFF" "B", 3);
	std::string ff_replaced("A\xEF\xBF\xBD" "B", 5);
	CHECK_EQ(untainted(ff_input, String::L_JS, &cs), ff_replaced);
	CHECK_EQ(untainted(ff_input, String::L_JSON, &cs), ff_replaced);
	CHECK_EQ(untainted(ff_input, String::L_HTML, &cs), ff_input);
	CHECK_EQ(untainted(ff_input, String::L_XML, &cs), ff_input);
	// Полный malformed UTF-8 проходит через untaint L_HTTP_COOKIE и L_JSON с не-UTF-8 client.
	const std::string malformed_three("\xEF\xFF\xFF", 3);
	String malformed_source=make_cord_string(malformed_three, String::L_TAINTED);
	std::string malformed_cookie=bytes(malformed_source.cstr_to_string_body_untaint(String::L_HTTP_COOKIE, 0, &cs1251));
	CHECK(language_oracle_ok(String::L_HTTP_COOKIE, malformed_three, malformed_cookie));
	std::string malformed_json=bytes(malformed_source.cstr_to_string_body_untaint(String::L_JSON, 0, &cs1251));
	CHECK(language_oracle_ok(String::L_JSON, malformed_three, malformed_json));

	// Обрезанный, legacy 5–6-байтный, surrogate и overlong UTF-8 безопасны.
	for(size_t i=0; i<sizeof(malformed_utf8)/sizeof(malformed_utf8[0]); i++) {
		const std::string& input=malformed_utf8[i];
		for(size_t l=0; l<sizeof(all_langs)/sizeof(all_langs[0]); l++) {
			String::Language lang=all_langs[l];
			SQL_Connection* connection=lang==String::L_SQL ? &sql.connection : 0;
			String source=make_cord_string(input, String::L_TAINTED);
			std::string out=bytes(source.cstr_to_string_body_untaint(lang, connection, &cs));
			CHECK(language_oracle_ok(lang, input, out));
		}
	}

	// NUL-экранирование проверяется в test_nul_contract.

	// file-spec и режимы безопасности путей.
	CHECK_EQ(untainted("ab: c*?", String::L_FILE_SPEC, &cs), std::string("ab_3A c_2A_3F"));
#ifdef WIN32
	CHECK_EQ(untainted("C:\\path", String::L_FILE_SPEC, &cs), std::string("C:\\path"));
#else
	CHECK_EQ(untainted("C:\\path", String::L_FILE_SPEC, &cs), std::string("C_3A\\path"));
#endif
	CHECK_EQ(untainted("a\r\nb", String::L_HTTP_HEADER, &cs), std::string("a  b"));
	CHECK_EQ(untainted("\\^$.[]|()?*+{}-", String::L_REGEX, &cs), std::string("\\\\\\^\\$\\.\\[\\]\\|\\(\\)\\?\\*\\+\\{\\}\\-"));
	CHECK_EQ(untainted("^$;@()[]{}:#\"", String::L_PARSER_CODE, &cs).find("^^"), size_t(0));
	String quote_source("a''b", String::L_TAINTED);
	CHECK_EQ(bytes(quote_source.cstr_to_string_body_untaint(String::L_SQL, &sql.connection, &cs)), std::string("a''''b"));

	// SQL без соединения падает с определённым сообщением.
	String sql_input("a'b", String::L_TAINTED);
	try {
		sql_input.cstr_to_string_body_untaint(String::L_SQL, 0, &cs);
		CHECK(false);
	} catch(const Exception& e) {
		CHECK_STREQ(e.comment(), "untaint in SQL language failed - no connection specified");
	}

	// Экранирование SQL через драйвер удваивает одинарные кавычки.
	String::Body sql_quoted=sql_input.cstr_to_string_body_untaint(String::L_SQL, &sql.connection, &cs);
	CHECK_EQ(bytes(sql_quoted), std::string("a''b"));

	// mail-header выдаёт одну строку заголовка для не-ASCII и управляющих данных.
	std::string mail=untainted("Привет, мир\r\nX: y", String::L_MAIL_HEADER, &cs);
	CHECK(!mail.empty());
	CHECK(http_header_safe(mail));
	CHECK(mail.find("=?UTF-8?B?")!=std::string::npos);

	// При не-UTF-8 клиентском charset путь Charset::escape/escape_JSON даёт валидный вывод.
	// U+2028/U+2029 не остаются сырыми в JS/JSON-выводе.
	CHECK_EQ(untainted("\xE2\x80\xA8", String::L_JS, &cs), std::string("\\u2028"));
	CHECK_EQ(untainted("\xE2\x80\xA9", String::L_JSON, &cs), std::string("\\u2029"));

	std::string utf8_out=untainted("Привет <tag>\"'", String::L_JSON, &cs1251);
	CHECK(valid_json_string(utf8_out));
	CHECK(utf8_out.find("\\u")!=std::string::npos);
	CHECK_EQ(untainted("Привет <tag>\"'", String::L_HTML, &cs1251), std::string("Привет &lt;tag&gt;&quot;&apos;"));

	// file-spec и режимы безопасности путей: точное документированное кодирование по режимам.
	String path("a/../b\\c\x01", String::L_TAINTED);
	pa_path_safety=PATH_SAFETY_NONE;
	CHECK_EQ(bytes(backslashes_to_slashes(path)), std::string("a/../b/c\x01"));
	pa_path_safety=PATH_SAFETY_MIN;
#ifdef WIN32
	CHECK_EQ(bytes(backslashes_to_slashes(path)), std::string("a/../b/c\x01"));
#else
	CHECK_EQ(bytes(backslashes_to_slashes(path)), std::string("a/../b_5Cc\x01"));
#endif
	pa_path_safety=PATH_SAFETY_DEFAULT;
#ifdef WIN32
	CHECK_EQ(bytes(backslashes_to_slashes(path)), std::string("a/../b/c_01"));
#else
	CHECK_EQ(bytes(backslashes_to_slashes(path)), std::string("a/../b_5Cc_01"));
#endif
	pa_path_safety=PATH_SAFETY_MAX;
	CHECK_EQ(bytes(backslashes_to_slashes(path)), std::string("a_2F_2E_2E_2Fb_5Cc_01"));
	pa_path_safety=PATH_SAFETY_DEFAULT;
	String clean_path("a/../b\\c", String::L_CLEAN);
	pa_path_safety=PATH_SAFETY_MAX;
	CHECK_EQ(bytes(backslashes_to_slashes(clean_path)), std::string("a/../b/c"));
	pa_path_safety=PATH_SAFETY_DEFAULT;

	// Все байты в file-spec и режимах TAINTED-FILE-PATH-SAFETY.
	for(int byte=1; byte<=255; byte++) {
		std::string raw("a");
		raw.push_back((char)byte);
		raw.push_back('b');
		String tainted_path(raw.c_str(), String::L_TAINTED);
		std::string normalized=raw;
		for(size_t k=0; k<normalized.size(); k++)
			if(normalized[k]=='\\')
				normalized[k]='/';
		pa_path_safety=PATH_SAFETY_NONE;
		CHECK_EQ(bytes(backslashes_to_slashes(tainted_path)), normalized);
		pa_path_safety=PATH_SAFETY_MIN;
		std::string out=bytes(backslashes_to_slashes(tainted_path));
		CHECK(out.find('\\')==std::string::npos);
		if(byte=='\\') {
#ifndef WIN32
			CHECK_EQ(out, std::string("a_5Cb"));
#endif
		} else
			CHECK_EQ(out, normalized);
		pa_path_safety=PATH_SAFETY_DEFAULT;
		out=bytes(backslashes_to_slashes(tainted_path));
		CHECK(out.find('\\')==std::string::npos);
		for(size_t k=0; k<out.size(); k++)
			CHECK(static_cast<unsigned char>(out[k])>=0x20 || out[k]=='_');
		if(static_cast<unsigned char>(byte)<0x20)
			CHECK(out.find('_')!=std::string::npos);
#ifndef WIN32
		if(byte=='\\')
			CHECK(out.find("_5C")!=std::string::npos);
#endif
		pa_path_safety=PATH_SAFETY_MAX;
		out=bytes(backslashes_to_slashes(tainted_path));
		CHECK(out.find('/')==std::string::npos && out.find('\\')==std::string::npos);
		CHECK(out.find("..")==std::string::npos);
		for(size_t k=0; k<out.size(); k++)
			CHECK(static_cast<unsigned char>(out[k])>=0x20 || out[k]=='_');
		if(byte=='/')
			CHECK_EQ(out, std::string("a_2Fb"));
		if(byte=='\\')
			CHECK_EQ(out, std::string("a_5Cb"));
		if(static_cast<unsigned char>(byte)<0x20)
			CHECK(out.find('_')!=std::string::npos);
	}
	pa_path_safety=PATH_SAFETY_DEFAULT;

	// Безопасность сохраняется для пар source/client charset-ов и языков.
	Charset& latin1=pa_charsets.get_direct("ISO-8859-1");
	Charset* charsets[]={ &utf8, &latin1, &win1251 };
	std::string inputs[3];
	inputs[0]="Привет <tag>&\"'\\\n\r\t;@()[]{}:# /..\\\x01 😀";
	inputs[1]="Caf\xE9 <tag>&\"'\\\n\r\t;@()[]{}:# /..\\\x01";
	inputs[2]="\xCF\xF0\xE8\xE2\xE5\xF2 <tag>&\"'\\\n\r\t;@()[]{}:# /..\\\x01";
	for(size_t si=0; si<3; si++) {
		for(size_t ci=0; ci<3; ci++) {
			Request_charsets pair(*charsets[si], *charsets[ci], *charsets[si]);
			for(size_t l=0; l<sizeof(langs)/sizeof(langs[0]); l++) {
				String::Language lang=langs[l];
				SQL_Connection* connection=lang==String::L_SQL ? &sql.connection : 0;
				String source=make_cord_string(inputs[si], String::L_TAINTED);
				std::string out=bytes(source.cstr_to_string_body_untaint(lang, connection, &pair));
				bool require_utf8=charsets[si]->isUTF8();
				CHECK(language_oracle_ok(lang, inputs[si], out, require_utf8));
			}
		}
	}
}

static void test_untaint_client_charsets() {
	Charset& utf8=pa_charsets.get_direct("UTF-8");
	Charset& win1251=pa_charsets.get_direct("WINDOWS-1251");
	Charset& koi8r=pa_charsets.get_direct("KOI8-R");
	Request_charsets cs1251(utf8, win1251, utf8);
	Request_charsets cs_koi8(utf8, koi8r, utf8);
	Request_charsets* clients[]={ &cs1251, &cs_koi8 };

	struct Case {
		std::string input;
		std::string js;
		std::string json;
	};
	static const Case cases[]={
		{ std::string("A\xFF" "B", 3), "A\\uFFFDB", "A\\uFFFDB" },
		{ std::string("\xD0", 1), "\\uFFFD", "\\uFFFD" },
		{ std::string("\xE2\x80", 2), "\\uFFFD", "\\uFFFD" },
		{ std::string("\xF0\x9F\x98", 3), "\\uFFFD", "\\uFFFD" },
		{ std::string("\xED\xA0\x80", 3), "\\uFFFD\\uFFFD\\uFFFD", "\\uFFFD\\uFFFD\\uFFFD" },
		{ std::string("\xC0\x80", 2), "\\uFFFD\\uFFFD", "\\uFFFD\\uFFFD" },
		{ std::string("\xF8\x88\x80\x80\x80", 5), "\\uFFFD\\uFFFD\\uFFFD\\uFFFD\\uFFFD", "\\uFFFD\\uFFFD\\uFFFD\\uFFFD\\uFFFD" },
		{ std::string("\xFC\x84\x80\x80\x80\x80", 6), "\\uFFFD\\uFFFD\\uFFFD\\uFFFD\\uFFFD\\uFFFD", "\\uFFFD\\uFFFD\\uFFFD\\uFFFD\\uFFFD\\uFFFD" },
		{ std::string("A\0B", 3), "A\\x00B", "A?B" },
		{ std::string("A\0\xFF" "B", 4), "A\\x00\\uFFFDB", "A?\\uFFFDB" }
	};
	for(Request_charsets* client: clients) {
		for(const Case& item: cases) {
			std::string js=untainted(item.input, String::L_JS, client);
			CHECK_EQ(js, item.js);
			CHECK(language_oracle_ok(String::L_JS, item.input, js));
			std::string json=untainted(item.input, String::L_JSON, client);
			CHECK_EQ(json, item.json);
			CHECK(language_oracle_ok(String::L_JSON, item.input, json));
		}
		std::string ff("A\xFF" "B", 3);
		CHECK_EQ(untainted(ff, String::L_HTML, client), ff);
		CHECK_EQ(untainted(ff, String::L_XML, client), ff);
		CHECK_EQ(untainted("Привет", String::L_JS, client), std::string("Привет"));
	}

	Request_charsets cs_src_win(win1251, utf8, utf8);
	std::string cp1251("A\xCF" "B", 3);
	CHECK_EQ(untainted(cp1251, String::L_JS, &cs_src_win), cp1251);
	Request_charsets cs_src_win_client_win(win1251, win1251, win1251);
	CHECK_EQ(untainted(cp1251, String::L_JSON, &cs_src_win_client_win), std::string("A\\u041FB"));
}

static void test_untaint_html_uri_as_is_batch() {
	Charset& utf8=pa_charsets.get_direct("UTF-8");
	Charset& win1251=pa_charsets.get_direct("WINDOWS-1251");
	Request_charsets cs(utf8, utf8, utf8);
	Request_charsets cs1251(utf8, win1251, utf8);

	std::string html_input("  a \t\n <&>\"'");
	html_input.push_back('\0');
	html_input+=" b\t c";
	std::string html_plain("  a \t\n &lt;&amp;&gt;&quot;&apos;? b\t c");
	std::string html_optimized("a &lt;&amp;&gt;&quot;&apos;? b\tc");
	CHECK_EQ(untainted(html_input, String::L_HTML, &cs), html_plain);
	CHECK_EQ(untainted(html_input, static_cast<String::Language>(String::L_HTML|String::L_OPTIMIZE_BIT), &cs), html_optimized);
	String html_flat=make_cord_string(html_input, String::L_TAINTED);
	CHECK_EQ(bytes(html_flat.cstr_to_string_body_untaint(String::L_HTML, 0, &cs)), html_plain);
	String html_rope_input=make_rope_string("  a \t\n <&>\"' b\t c", String::L_TAINTED);
	CHECK_EQ(bytes(html_rope_input.cstr_to_string_body_untaint(String::L_HTML, 0, &cs)),
		std::string("  a \t\n &lt;&amp;&gt;&quot;&apos; b\t c"));
	CHECK(language_oracle_ok(String::L_HTML, html_input, html_plain));

	std::string uri_input="Az_-./*?";
	uri_input.push_back('\0');
	uri_input+="Привет";
	std::string uri_expected="Az_-./*%3F%00%D0%9F%D1%80%D0%B8%D0%B2%D0%B5%D1%82";
	CHECK_EQ(untainted(uri_input, String::L_URI, &cs), uri_expected);
	String uri_rope=make_rope_string("Az_-./*?Привет", String::L_TAINTED);
	CHECK_EQ(bytes(uri_rope.cstr_to_string_body_untaint(String::L_URI, 0, &cs)),
		std::string("Az_-./*%3F%D0%9F%D1%80%D0%B8%D0%B2%D0%B5%D1%82"));
	CHECK_EQ(untainted("Привет", String::L_URI, &cs1251), std::string("%CF%F0%E8%E2%E5%F2"));
	CHECK(language_oracle_ok(String::L_URI, uri_input, uri_expected));

	std::string as_is_input(" \t a  \n b ");
	as_is_input.push_back('\0');
	as_is_input+=" c";
	std::string as_is_optimized("a b ");
	as_is_optimized.push_back('\0');
	as_is_optimized+=" c";
	CHECK_EQ(untainted(as_is_input, String::L_AS_IS, &cs), as_is_input);
	CHECK_EQ(untainted(as_is_input, static_cast<String::Language>(String::L_AS_IS|String::L_OPTIMIZE_BIT), &cs), as_is_optimized);
	std::string as_is_rope_text(" \t a  \n b c");
	String as_is_rope=make_rope_string(as_is_rope_text, String::L_TAINTED);
	CHECK_EQ(bytes(as_is_rope.cstr_to_string_body_untaint(
		static_cast<String::Language>(String::L_AS_IS|String::L_OPTIMIZE_BIT), 0, &cs)), std::string("a b c"));

	String mixed_html("prefix <", String::L_CLEAN);
	mixed_html.append(String("a&b", String::L_TAINTED), String::L_HTML);
	mixed_html << String("> suffix", String::L_CLEAN);
	CHECK_EQ(bytes(mixed_html.cstr_to_string_body_untaint(String::L_HTML, 0, &cs)),
		std::string("prefix <a&amp;b> suffix"));

	String mixed_uri("/q?", String::L_CLEAN);
	mixed_uri.append(String("a b", String::L_TAINTED), String::L_URI);
	mixed_uri << String("&x", String::L_CLEAN);
	CHECK_EQ(bytes(mixed_uri.cstr_to_string_body_untaint(String::L_URI, 0, &cs)),
		std::string("/q?a%20b&x"));

	std::string long_fn_text(80, 'x');
	long_fn_text[10]='&';
	long_fn_text[40]='\0';
	std::string long_fn_html(10, 'x');
	long_fn_html+="&amp;";
	long_fn_html+=std::string(29, 'x');
	long_fn_html+="?";
	long_fn_html+=std::string(39, 'x');
	String long_fn=make_cord_string(long_fn_text, String::L_TAINTED);
	CHECK_EQ(bytes(long_fn.cstr_to_string_body_untaint(String::L_HTML, 0, &cs)), long_fn_html);
	CHECK_EQ(bytes(long_fn.cstr_to_string_body_untaint(String::L_AS_IS, 0, &cs)), long_fn_text);
}

static void test_untaint_utf8_buffered_paths() {
	Charset& utf8=pa_charsets.get_direct("UTF-8");
	Charset& win1251=pa_charsets.get_direct("WINDOWS-1251");
	Request_charsets cs(utf8, utf8, utf8);
	Request_charsets cs1251(utf8, win1251, utf8);
	std::string input="Привет <tag>&\"'\\";
	input+=std::string("\xE2\x80\xA8", 3);
	input+="мир";

	std::string flat_js=untainted(input, String::L_JS, &cs);
	std::string flat_json=untainted(input, String::L_JSON, &cs);
	std::string flat_json1251=untainted(input, String::L_JSON, &cs1251);

	// Целиком rope-тело без кэширования плоской копии в исходном Body.
	String rope=make_rope_string(input, String::L_TAINTED);
	CHECK_EQ(bytes(rope.cstr_to_string_body_untaint(String::L_JS, 0, &cs)), flat_js);
	CHECK(language_oracle_ok(String::L_JS, input, flat_js));
	CHECK_EQ(bytes(rope.cstr_to_string_body_untaint(String::L_JSON, 0, &cs)), flat_json);
	CHECK(language_oracle_ok(String::L_JSON, input, flat_json));
	CHECK_EQ(bytes(rope.cstr_to_string_body_untaint(String::L_JSON, 0, &cs1251)), flat_json1251);
	CHECK(language_oracle_ok(String::L_JSON, input, flat_json1251));

	// Смешанные языки: tainted-фрагмент в середине идёт через mid(), а не через всё тело.
	String tainted_rope=make_rope_string(input, String::L_TAINTED);
	String mixed_json("prefix:", String::L_CLEAN);
	mixed_json.append(tainted_rope, String::L_JSON);
	mixed_json << String(":suffix", String::L_CLEAN);
	CHECK_EQ(bytes(mixed_json.cstr_to_string_body_untaint(String::L_JSON, 0, &cs)),
		"prefix:" + flat_json + ":suffix");

	String mixed_js("prefix:", String::L_CLEAN);
	mixed_js.append(make_rope_string(input, String::L_TAINTED), String::L_JS);
	mixed_js << String(":suffix", String::L_CLEAN);
	CHECK_EQ(bytes(mixed_js.cstr_to_string_body_untaint(String::L_JS, 0, &cs)),
		"prefix:" + flat_js + ":suffix");

	String mixed_json1251("prefix:", String::L_CLEAN);
	mixed_json1251.append(make_rope_string(input, String::L_TAINTED), String::L_JSON);
	mixed_json1251 << String(":suffix", String::L_CLEAN);
	CHECK_EQ(bytes(mixed_json1251.cstr_to_string_body_untaint(String::L_JSON, 0, &cs1251)),
		"prefix:" + flat_json1251 + ":suffix");
}

static void test_taint_conversion() {
	Charset& utf8=pa_charsets.get_direct("UTF-8");
	Request_charsets cs(utf8, utf8, utf8);
	String dangerous("a<b&c>\"'", String::L_CLEAN);
	CHECK_EQ(bytes(dangerous.cstr_to_string_body_taint(String::L_HTML, 0, &cs)),
		std::string("a&lt;b&amp;c&gt;&quot;&apos;"));
	CHECK_EQ(bytes(dangerous.cstr_to_string_body_taint(String::L_JSON, 0, &cs)),
		std::string("a<b&c>\\\"'"));
	CHECK_EQ(bytes(String("Привет", String::L_CLEAN).cstr_to_string_body_taint(String::L_URI, 0, &cs)),
		std::string("%D0%9F%D1%80%D0%B8%D0%B2%D0%B5%D1%82"));
	CHECK_STREQ(String("x<y", String::L_TAINTED).untaint_cstr(String::L_HTML, 0, &cs), "x&lt;y");
	Test_sql_environment sql;
	CHECK_STREQ(String("a'b", String::L_TAINTED).taint_cstr(String::L_SQL, &sql.connection, &cs), "a''b");
	try {
		dangerous.cstr_to_string_body_taint(String::L_SQL, 0, &cs);
		CHECK(false);
	} catch(const Exception& e) {
		CHECK_STREQ(e.comment(), "untaint in SQL language failed - no connection specified");
	}
	CHECK_EQ(bytes(String().cstr_to_string_body_taint(String::L_HTML, 0, &cs)), std::string(""));
}

static void test_nul_contract() {
	Charset& utf8=pa_charsets.get_direct("UTF-8");
	Charset& win1251=pa_charsets.get_direct("WINDOWS-1251");
	Request_charsets cs(utf8, utf8, utf8);
	std::string nul("A\0B", 3);
	String hold=make_cord_string(nul, String::L_CLEAN);
	CHECK_EQ(hold.length(), 3u);
	CHECK_EQ(bytes(hold), nul);
	CHECK(hold.check_lang(String::L_CLEAN, 0, 3));
	String::Body body(CORD_from_fn(cord_char, const_cast<std::string*>(&nul), nul.size()));
	CHECK_EQ(body.length(), 3u);
	CHECK_EQ(bytes(body), nul);
	CHECK_EQ(body.get_hash_code(), body.get_hash_code());

	// NUL и хвост сохраняются для языков контракта #830.
	Request_charsets cs1251(utf8, win1251, utf8);
	CHECK_EQ(untainted(nul, String::L_JSON, &cs), std::string("A\\u0000B"));
	CHECK_EQ(untainted(nul, String::L_JSON, &cs1251), std::string("A?B"));
	CHECK_EQ(untainted(nul, String::L_HTTP_COOKIE, &cs), std::string("A?B"));
	CHECK_EQ(untainted(nul, String::L_XML, &cs), std::string("A!B"));
	CHECK_EQ(untainted(nul, String::L_FILE_SPEC, &cs), std::string("A_00B"));
	CHECK_EQ(untainted(nul, String::L_HTTP_COOKIE, 0), std::string("A%00B"));
	CHECK_EQ(untainted(nul, String::L_MAIL_HEADER, 0), std::string("A?B"));
	CHECK_EQ(untainted(nul, String::L_AS_IS, 0), std::string("A\0B", 3));
	CHECK_EQ(untainted(nul, String::L_URI, 0), std::string("A%00B"));
	CHECK_EQ(untainted(nul, static_cast<String::Language>(String::L_HTTP_COOKIE|String::L_OPTIMIZE_BIT), 0), std::string("A%00B"));
	CHECK_EQ(untainted(nul, static_cast<String::Language>(String::L_AS_IS|String::L_OPTIMIZE_BIT), &cs), std::string("A\0B", 3));
	CHECK_EQ(untainted(nul, static_cast<String::Language>(String::L_HTML|String::L_OPTIMIZE_BIT), &cs), std::string("A?B"));
	CHECK_EQ(untainted(nul, static_cast<String::Language>(String::L_XML|String::L_OPTIMIZE_BIT), &cs), std::string("A!B"));

	// path safety по умолчанию кодирует управляющий NUL как _00 и сохраняет хвост.
	Path_safety saved_path_safety=pa_path_safety;
	pa_path_safety=PATH_SAFETY_DEFAULT;
	String path_source(body, String::L_TAINTED);
	CHECK_EQ(bytes(backslashes_to_slashes(path_source)), std::string("A_00B"));
	pa_path_safety=saved_path_safety;

	Test_sql_environment sql;
	struct Nul_case {
		String::Language lang;
		std::string expected;
		bool sql;
	};
	static const Nul_case nul_cases[]={
		{ String::L_CLEAN, std::string("A\0B", 3), false },
		{ String::L_AS_IS, std::string("A\0B", 3), false },
		{ String::L_HTML, "A?B", false },
		{ String::L_XML, "A!B", false },
		{ String::L_JSON, "A\\u0000B", false },
		{ String::L_JS, "A\\x00B", false },
		{ String::L_URI, "A%00B", false },
		{ String::L_REGEX, "A\\?B", false },
		{ String::L_PARSER_CODE, "A?B", false },
		{ String::L_FILE_SPEC, "A_00B", false },
		{ String::L_HTTP_HEADER, "A?B", false },
		{ String::L_MAIL_HEADER, "A?B", false },
		{ String::L_SQL, "A?B", true }
	};
	String nul_source=make_cord_string(nul, String::L_TAINTED);
	for(size_t i=0; i<sizeof(nul_cases)/sizeof(nul_cases[0]); i++) {
		SQL_Connection* connection=nul_cases[i].sql ? &sql.connection : 0;
		std::string out=bytes(nul_source.cstr_to_string_body_untaint(nul_cases[i].lang, connection, &cs));
		CHECK_EQ(out, nul_cases[i].expected);
		String::Language optimized=static_cast<String::Language>(nul_cases[i].lang|String::L_OPTIMIZE_BIT);
		out=bytes(nul_source.cstr_to_string_body_untaint(optimized, connection, &cs));
		CHECK_EQ(out, nul_cases[i].expected);
	}
	CHECK(language_oracle_ok(String::L_REGEX, nul, untainted(nul, String::L_REGEX, &cs)));
	std::string nul_invalid("A\0\xFF" "B", 4);
	std::string nul_invalid_expected("A\\?\xFF" "B");
	CHECK_EQ(untainted(nul_invalid, String::L_REGEX, &cs), nul_invalid_expected);
	CHECK_EQ(untainted(nul_invalid, static_cast<String::Language>(String::L_REGEX|String::L_OPTIMIZE_BIT), &cs), nul_invalid_expected);
	CHECK_EQ(untainted(std::string("a  \0  b", 7), static_cast<String::Language>(String::L_AS_IS|String::L_OPTIMIZE_BIT), &cs), std::string("a \0 b", 5));

	// skipUTF8Char/lengthUTF8 тоже обрабатывают NUL по длине.
	static const XMLByte nul_utf8[]={'A', 0, 'B'};
	CHECK_EQ(lengthUTF8(nul_utf8, nul_utf8+3), 3u);
	CHECK_EQ(getUTF8BytePos(nul_utf8, nul_utf8+3, 3), 3u);
	CHECK_EQ(getUTF8CharPos(nul_utf8, nul_utf8+3, 2), 2u);
	String nul_string=make_cord_string(nul, String::L_CLEAN);
	CHECK_EQ(nul_string.length(utf8), 3u);
	CHECK_EQ(bytes(nul_string.mid(utf8, 1, 3)), std::string("\0B", 2));
	CHECK_EQ(bytes(nul_string.right(utf8, 2)), std::string("\0B", 2));

	// transcode и escape обрабатывают NUL по длине; NUL в UTF-8→1251 остаётся 0,
	// в 1251→UTF-8 и escape/escape_JSON заменяется на '?'.
	static const std::string nul_inputs[]={
		std::string("\0AB", 3), std::string("A\0B", 3), std::string("AB\0", 3), std::string("\0", 1)
	};
	for(const std::string& input: nul_inputs) {
		std::string replaced=replace_nul_with_question(input);
		String::C src(input.data(), input.size());
		CHECK_EQ(bytes(Charset::transcode(src, win1251, utf8)), replaced);
		CHECK_EQ(bytes(Charset::transcode(src, utf8, win1251)), input);
		CHECK_EQ(bytes(Charset::escape(src, utf8)), replaced);
		CHECK_EQ(bytes(Charset::escape_JSON(src, utf8)), replaced);
		CHECK_EQ(bytes(Charset::escape(src, win1251)), replaced);
		CHECK_EQ(bytes(Charset::escape_JSON(src, win1251)), replaced);
	}
	for(const char* name: single_byte_charsets) {
		Charset& charset=pa_charsets.get(String::Body(name));
		for(const std::string& input: nul_inputs) {
			std::string replaced=replace_nul_with_question(input);
			String::C src(input.data(), input.size());
			CHECK_EQ(bytes(Charset::transcode(src, charset, utf8)), replaced);
			CHECK_EQ(bytes(Charset::transcode(src, utf8, charset)), input);
		}
	}
}

static void test_transcode_and_unescape_fast_paths() {
	Charset& utf8=pa_charsets.get_direct("UTF-8");
	Charset& win1251=pa_charsets.get_direct("WINDOWS-1251");

	std::string unit="A";
	unit+="Привет";
	unit+="😀";
	unit.push_back('\0');
	unit+="x?";
	std::string long_utf8;
	for(int i=0; i<200; i++)
		long_utf8+=unit;
	CHECK(long_utf8.size()>2048);
	String::C short_to_1251=Charset::transcode(String::C(unit.data(), unit.size()), utf8, win1251);
	String::C long_to_1251=Charset::transcode(String::C(long_utf8.data(), long_utf8.size()), utf8, win1251);
	std::string expected_1251;
	for(int i=0; i<200; i++)
		expected_1251+=bytes(short_to_1251);
	CHECK_EQ(bytes(long_to_1251), expected_1251);

	// Одиночные continuation-байты дают &#128;.. и требуют 6 байт выхода на байт входа.
	std::string continuation_short(100, (char)0x80);
	String::C cont_short=Charset::transcode(String::C(continuation_short.data(), continuation_short.size()), utf8, win1251);
	std::string expected_continuation;
	for(int i=0; i<100; i++)
		expected_continuation+="&#128;";
	CHECK_EQ(bytes(cont_short), expected_continuation);
	std::string continuation_long(1200, (char)0x80);
	String::C cont_long=Charset::transcode(String::C(continuation_long.data(), continuation_long.size()), utf8, win1251);
	expected_continuation.clear();
	for(int i=0; i<1200; i++)
		expected_continuation+="&#128;";
	CHECK_EQ(bytes(cont_long), expected_continuation);
	for(int byte=0x80; byte<=0x9F; byte++) {
		std::string lone(200, (char)byte);
		String::C lone_out=Charset::transcode(String::C(lone.data(), lone.size()), utf8, win1251);
		std::string lone_expected;
		std::string entity="&#"+std::to_string(byte)+";";
		for(int i=0; i<200; i++)
			lone_expected+=entity;
		CHECK_EQ(bytes(lone_out), lone_expected);
	}

	std::string all_1251;
	for(int byte=0; byte<256; byte++)
		all_1251.push_back((char)byte);
	std::string long_1251;
	for(int i=0; i<10; i++)
		long_1251+=all_1251;
	String::C short_to_utf8=Charset::transcode(String::C(all_1251.data(), all_1251.size()), win1251, utf8);
	String::C long_to_utf8=Charset::transcode(String::C(long_1251.data(), long_1251.size()), win1251, utf8);
	std::string expected_utf8;
	for(int i=0; i<10; i++)
		expected_utf8+=bytes(short_to_utf8);
	CHECK_EQ(bytes(long_to_utf8), expected_utf8);

	std::string short_plain="abc def";
	size_t out_length=0;
	char* unescaped=unescape_chars(short_plain.c_str(), (int)short_plain.size(), &utf8, UNESCAPE_PLUS, &out_length);
	CHECK_EQ(std::string(unescaped, out_length), short_plain);
	std::string long_plain(300, 'z');
	unescaped=unescape_chars(long_plain.c_str(), (int)long_plain.size(), &utf8, UNESCAPE_PLUS, &out_length);
	CHECK_EQ(std::string(unescaped, out_length), long_plain);

	std::string short_escaped="a+b%20c";
	std::string expected_short="a b c";
	unescaped=unescape_chars(short_escaped.c_str(), (int)short_escaped.size(), &utf8, UNESCAPE_PLUS, &out_length);
	CHECK_EQ(std::string(unescaped, out_length), expected_short);
	std::string long_escaped(100, 'q');
	long_escaped+="+%41";
	std::string expected_long(100, 'q');
	expected_long+=" A";
	unescaped=unescape_chars(long_escaped.c_str(), (int)long_escaped.size(), &utf8, UNESCAPE_PLUS, &out_length);
	CHECK_EQ(std::string(unescaped, out_length), expected_long);

	std::string js_escaped(100, 'x');
	js_escaped+="\\u0410";
	std::string expected_js(100, 'x');
	expected_js+="А";
	unescaped=unescape_chars(js_escaped.c_str(), (int)js_escaped.size(), &utf8, UNESCAPE_JS, &out_length);
	CHECK_EQ(std::string(unescaped, out_length), expected_js);
	std::string nul_input("A\0B", 3);
	unescaped=unescape_chars(nul_input.data(), (int)nul_input.size(), &utf8, UNESCAPE_DEFAULT, &out_length);
	CHECK_EQ(std::string(unescaped, out_length), nul_input);
}

static void test_escape_fast_paths() {
	Charset& utf8=pa_charsets.get_direct("UTF-8");
	Charset& win1251=pa_charsets.get_direct("WINDOWS-1251");
	CHECK_EQ(bytes(Charset::escape(String::C("A b/?", 5), utf8)), std::string("A%20b/%3F"));
	CHECK_EQ(bytes(Charset::escape(String::C("A\0B", 3), utf8)), std::string("A?B"));
	CHECK_EQ(bytes(Charset::escape(String::C("😀", 4), utf8)), std::string("%uD83D%uDE00"));
	std::string line_sep("\xE2\x80\xA8", 3);
	CHECK_EQ(bytes(Charset::escape(String::C(line_sep.data(), line_sep.size()), utf8)), std::string("%u2028"));
	std::string malformed("\xED\xA0\x80", 3);
	CHECK_EQ(bytes(Charset::escape(String::C(malformed.data(), malformed.size()), utf8)), std::string("%uD800"));
	std::string truncated("A\xD0", 2);
	CHECK_EQ(bytes(Charset::escape(String::C(truncated.data(), truncated.size()), utf8)), std::string("A"));

	std::string unit="a b/?";
	unit.push_back('\0');
	unit+="Привет";
	unit+="😀";
	unit+="\n\t<>";
	unit+=line_sep;
	String::C unit_out=Charset::escape(String::C(unit.data(), unit.size()), utf8);
	std::string long_utf8;
	for(int i=0; i<150; i++)
		long_utf8+=unit;
	CHECK(long_utf8.size()>1024);
	String::C long_out=Charset::escape(String::C(long_utf8.data(), long_utf8.size()), utf8);
	std::string expected;
	for(int i=0; i<150; i++)
		expected+=bytes(unit_out);
	CHECK_EQ(bytes(long_out), expected);

	std::string win_one_str("\xCF", 1);
	std::string win_one_escaped=bytes(Charset::escape(String::C(win_one_str.data(), win_one_str.size()), win1251));
	std::string win_short(256, '\xCF');
	String::C win_short_out=Charset::escape(String::C(win_short.data(), win_short.size()), win1251);
	std::string expected_win_short;
	for(int i=0; i<256; i++)
		expected_win_short+=win_one_escaped;
	CHECK_EQ(bytes(win_short_out), expected_win_short);

	std::string win="Привет мир 123";
	String::C win_out=Charset::escape(String::C(win.data(), win.size()), win1251);
	std::string long_win;
	for(int i=0; i<100; i++)
		long_win+=win;
	CHECK(long_win.size()>1024);
	String::C long_win_out=Charset::escape(String::C(long_win.data(), long_win.size()), win1251);
	std::string expected_win;
	for(int i=0; i<100; i++)
		expected_win+=bytes(win_out);
	CHECK_EQ(bytes(long_win_out), expected_win);
}

static void test_unescape_nul() {
	Charset& utf8=pa_charsets.get_direct("UTF-8");

	auto check_unescape=[&](const char* input, Unescape_options options, const std::string& expected) {
		size_t length=0;
		char* result=unescape_chars(input, static_cast<int>(strlen(input)), &utf8, options, &length);
		CHECK_EQ(length, expected.size());
		CHECK_EQ(std::string(result, length), expected);
	};
	check_unescape("A%00B", UNESCAPE_PLUS, std::string("A\0B", 3));
	check_unescape("%00AB", UNESCAPE_PLUS, std::string("\0AB", 3));
	check_unescape("%00", UNESCAPE_PLUS, std::string("\0", 1));
	check_unescape("A%00B", UNESCAPE_JS, std::string("A\0B", 3));
	check_unescape("A\\00B", UNESCAPE_JS, std::string("A\0B", 3));
	check_unescape("%00AB", UNESCAPE_JS, std::string("\0AB", 3));
	check_unescape("%00", UNESCAPE_JS, std::string("\0", 1));
	// \u0000 сохраняет существующую семантику замены '?'.
	check_unescape("A\\u0000B", UNESCAPE_JS, std::string("A?B", 3));

	// uri_to_path() keeps C-string path semantics: NUL terminates the path.
	CHECK_EQ(std::string(uri_to_path("/dir/A%00B")), std::string("/dir/A"));

	String::Body body=pa_body_from_chars("A\0B", 3);
	CHECK_EQ(body.length(), 3u);
	CHECK_EQ(bytes(body), std::string("A\0B", 3));
	String::Body leading=pa_body_from_chars("\0AB", 3);
	CHECK_EQ(leading.length(), 3u);
	CHECK_EQ(bytes(leading), std::string("\0AB", 3));
	CHECK_EQ(pa_body_from_chars("", 0).length(), 0u);

	// untaint as-is не падает на строке с ведущим NUL и сохраняет хвост.
	Request_charsets cs(utf8, utf8, utf8);
	String leading_source(leading, String::L_TAINTED);
	CHECK_EQ(bytes(leading_source.cstr_to_string_body_untaint(String::L_AS_IS, 0, &cs)), std::string("\0AB", 3));

	// cstr() не кэширует плоскую копию с NUL: длина и CORD-операции остаются верными.
	String::Body mid_body=pa_body_from_chars("A\0B", 3);
	CHECK(mid_body.cstr()[0]=='A');
	CHECK_EQ(mid_body.length(), 3u);
	CHECK_EQ(bytes(mid_body), std::string("A\0B", 3));
	String mid_source(mid_body, String::L_TAINTED);
	CHECK_EQ(bytes(mid_source.cstr_to_string_body_untaint(String::L_FILE_SPEC, 0, &cs)), std::string("A_00B"));
}

static void test_shared_data_and_state_extended() {
	Charset& utf8=pa_charsets.get_direct("UTF-8");
	Charset& win1251=pa_charsets.get_direct("WINDOWS-1251");
	Request_charsets cs(utf8, utf8, utf8);
	Request_charsets cs_win(win1251, utf8, utf8);

	CHECK_EQ(bytes(String::Empty), std::string(""));
	CHECK_EQ(String::Empty.length(), 0u);
	String copy(String::Empty);
	CHECK(copy.is_empty());
	String scratch=copy;
	scratch<<"abc";
	CHECK_EQ(bytes(String::Empty), std::string(""));
	CHECK_EQ(bytes(copy), std::string(""));
	CHECK_EQ(bytes(scratch), std::string("abc"));

	// Алиасы независимы, общие данные CORD не изменяются.
	String first("shared");
	String alias(first);
	String other("other");
	alias<<"-tail";
	CHECK_EQ(bytes(first), std::string("shared"));
	CHECK_EQ(bytes(other), std::string("other"));
	CHECK_EQ(bytes(alias), std::string("shared-tail"));

	String::Body body("cache");
	String::Body body_copy(body);
	uint initial_hash=body.get_hash_code();
	CHECK_EQ(body_copy.get_hash_code(), initial_hash);
	body.append('d');
	CHECK_EQ(bytes(body), std::string("cached"));
	CHECK_EQ(bytes(body_copy), std::string("cache"));
	CHECK_EQ(body_copy.get_hash_code(), initial_hash);
	// Кэш хеша намеренно не сбрасывается append-операциями (см. pa_string.h):
	// после append возвращается прежний хеш; clear() его сбрасывает.
	CHECK_EQ(body.get_hash_code(), initial_hash);
	String::Body fresh_append("cache");
	fresh_append.append('d');
	String::Body cached_value("cached");
	CHECK_EQ(fresh_append.get_hash_code(), cached_value.get_hash_code());
	body.clear();
	CHECK_EQ(body.length(), 0u);
	body.append_know_length("cache", 5);
	CHECK_EQ(body.get_hash_code(), initial_hash);

	// Плоские строки с байтами заголовка в body и languages CORD остаются данными.
	static const char header_flat[]={ 0x01, 0x03, 'x', 0x01, 0x03, 0 };
	String::Body header_body(String::C(header_flat, 5));
	CHECK_EQ(bytes(header_body), std::string(header_flat, 5));
	CHECK_EQ(header_body.pos("x"), 2u);
	CHECK_EQ(bytes(header_body.mid(1, 4)), std::string(header_flat+1, 4));
	String header_string(String::C(header_flat, 5), String::L_HTML);
	CHECK_EQ(bytes(header_string), std::string(header_flat, 5));
	CHECK(header_string.check_lang(String::L_HTML, 0, 5));
	String mixed_header(String::C(header_flat, 5), String::L_CLEAN);
	mixed_header.append(String("tail", String::L_TAINTED), String::L_HTML);
	CHECK_EQ(bytes(mixed_header), std::string(header_flat, 5)+"tail");
	CHECK_EQ(visible_langs(mixed_header), std::string("00000HHHH"));
	CHECK(mixed_header.check_lang(String::L_CLEAN, 0, 5));
	CHECK(!mixed_header.check_lang(String::L_CLEAN, 0, 9));
	CHECK(mixed_header.check_lang(String::L_HTML, 0, 9));
	String mixed_header_slice=mixed_header.mid(1, 7);
	CHECK_EQ(bytes(mixed_header_slice), std::string(header_flat+1, 4)+"ta");
	CHECK_EQ(visible_langs(mixed_header_slice), std::string("0000HH"));

	// Нет утечки состояния между charset-ами, языками и запросами.
	std::string html1=untainted("<a>&\"'", String::L_HTML, &cs);
	std::string html2=untainted("<a>&\"'", String::L_HTML, &cs_win);
	std::string html3=untainted("<a>&\"'", String::L_HTML, &cs);
	CHECK_EQ(html1, html2);
	CHECK_EQ(html1, html3);
	std::string json1=untainted("Привет", String::L_JSON, &cs);
	CHECK_EQ(untainted("Привет", String::L_JSON, &cs_win).empty(), false);
	CHECK_EQ(untainted("Привет", String::L_JSON, &cs), json1);
	String& escape1=Charset::escape(String("a<b"), utf8);
	String& escape2=Charset::escape(String("a<b"), win1251);
	String& escape3=Charset::escape(String("a<b"), utf8);
	CHECK_EQ(bytes(escape1), bytes(escape3));
	CHECK(escape2.length()>0);
	String case1=String("привет").change_case(utf8, String::CC_UPPER);
	String case2=String("привет").change_case(utf8, String::CC_UPPER);
	CHECK_EQ(bytes(case1), bytes(case2));
	CHECK_EQ(std::string(String::lang2name(String::name2lang(String("html")))), std::string("html"));

	Charset& latin1=pa_charsets.get_direct("ISO-8859-1");
	std::vector<const char*> name_pointers;
	std::vector<std::string> name_texts;
	for(size_t i=0; i<accepted_language_names_count; i++) {
		String::Language lang=String::name2lang(String(accepted_language_names[i]));
		const char* name=String::lang2name(lang);
		name_pointers.push_back(name);
		name_texts.push_back(name ? name : "");
	}
	Charset* snapshot_charsets[]={ &utf8, &latin1, &win1251 };
	std::string snapshot_bytes;
	for(int byte=1; byte<256; byte++)
		snapshot_bytes.push_back((char)byte);
	std::vector<std::string> charset_baselines;
	for(size_t i=0; i<sizeof(snapshot_charsets)/sizeof(snapshot_charsets[0]); i++) {
		String::C src(snapshot_bytes.data(), snapshot_bytes.size());
		String::C out=Charset::transcode(src, *snapshot_charsets[i], utf8);
		charset_baselines.push_back(std::string(out.str, out.length));
	}
	Request_charsets pairs[]={
		Request_charsets(utf8, utf8, utf8),
		Request_charsets(utf8, win1251, win1251),
		Request_charsets(win1251, utf8, win1251)
	};
	static const String::Language state_langs[]={
		String::L_HTML, String::L_XML, String::L_JSON, String::L_JS, String::L_URI,
		String::L_REGEX, String::L_PARSER_CODE, String::L_FILE_SPEC,
		String::L_HTTP_HEADER, String::L_MAIL_HEADER, String::L_HTTP_COOKIE, String::L_AS_IS
	};
	std::string state_input="<>&\"'\\\n\r\t;@()[]{}:# abc 123 /..\\\x01";
	const size_t pair_count=sizeof(pairs)/sizeof(pairs[0]);
	const size_t lang_count=sizeof(state_langs)/sizeof(state_langs[0]);
	String state_source=make_cord_string(state_input, String::L_TAINTED);
	std::vector<std::string> baselines(pair_count*lang_count);
	for(size_t p=0; p<pair_count; p++)
		for(size_t l=0; l<lang_count; l++)
			baselines[p*lang_count+l]=bytes(state_source.cstr_to_string_body_untaint(state_langs[l], 0, &pairs[p]));
	String source("A<B&'C", String::L_TAINTED);
	std::string source_before=bytes(source);
	std::string source_langs_before=visible_langs(source);
	int charset_count_before=pa_charsets.count();
	for(int round=0; round<10; round++) {
		for(size_t p=0; p<pair_count; p++) {
			for(size_t l=lang_count; l-- > 0; ) {
				String::Language lang=state_langs[l];
				std::string out=bytes(state_source.cstr_to_string_body_untaint(lang, 0, &pairs[p]));
				if(out!=baselines[p*lang_count+l]) {
					CHECK_EQ(out, baselines[p*lang_count+l]);
					break;
				}
			}
		}
		CHECK_EQ(bytes(latin1.NAME()), std::string("ISO-8859-1"));
	}
	CHECK_EQ(bytes(source), source_before);
	CHECK_EQ(visible_langs(source), source_langs_before);
	CHECK_EQ(pa_charsets.count(), charset_count_before);
	CHECK(pa_charsets.get_if_exists("UTF-8")==&utf8);
	CHECK(pa_charsets.get_if_exists("ISO-8859-1")==&latin1);
	for(size_t i=0; i<accepted_language_names_count; i++) {
		String::Language lang=String::name2lang(String(accepted_language_names[i]));
		const char* name=String::lang2name(lang);
		CHECK(name==name_pointers[i]);
		CHECK_EQ(std::string(name ? name : ""), name_texts[i]);
	}
	for(size_t i=0; i<sizeof(snapshot_charsets)/sizeof(snapshot_charsets[0]); i++) {
		String::C src(snapshot_bytes.data(), snapshot_bytes.size());
		String::C out=Charset::transcode(src, *snapshot_charsets[i], utf8);
		CHECK_EQ(std::string(out.str, out.length), charset_baselines[i]);
	}
}

// Запускается первым в main, чтобы потоки одновременно выполняли первую
// ленивую инициализацию Name2lang_hash и другие кэши.
static void test_threaded_caches() {
	Charset& utf8=pa_charsets.get_direct("UTF-8");
	const size_t thread_count=4;
	std::atomic<size_t> ready(0);
	std::atomic<bool> go(false);
	std::vector<int> ok(thread_count, 0);
	std::vector<std::thread> threads;
	for(size_t t=0; t<thread_count; t++) {
		threads.emplace_back([&, t]() {
			ready.fetch_add(1);
			while(!go.load())
				std::this_thread::yield();
			bool good=true;
			for(int round=0; round<200 && good; round++) {
				for(size_t i=0; i<accepted_language_names_count; i++) {
					String name(accepted_language_names[i]);
					String::Language lang=String::name2lang(name);
					if(!lang || !String::lang2name(lang) || strcmp(String::lang2name(lang), accepted_language_names[i])!=0)
						good=false;
				}
				String value("привет Мир");
				String& upper=value.change_case(utf8, String::CC_UPPER);
				if(bytes(upper)!=std::string("ПРИВЕТ МИР"))
					good=false;
				String::Body body("hash");
				if(body.get_hash_code()!=String::Body("hash").get_hash_code())
					good=false;
			}
			ok[t]=good ? 1 : 0;
		});
	}
	while(ready.load()<thread_count)
		std::this_thread::yield();
	go.store(true);
	for(size_t t=0; t<threads.size(); t++)
		threads[t].join();
	for(size_t t=0; t<ok.size(); t++)
		CHECK_EQ(ok[t], 1);
}

static void run_test(const char* name, void (*fn)()) {
	try {
		fn();
	} catch(const Exception& e) {
		apus_test::report_failure(__FILE__, __LINE__, (std::string(name) + ": exception " + (e.type() ? e.type() : "") + ": " + (e.comment() ? e.comment() : "")).c_str());
	} catch(const std::exception& e) {
		apus_test::report_failure(__FILE__, __LINE__, (std::string(name) + ": std::exception " + e.what()).c_str());
	} catch(...) {
		apus_test::report_failure(__FILE__, __LINE__, (std::string(name) + ": unknown exception").c_str());
	}
}

int main() {
	run_test("threaded_caches", test_threaded_caches);
	run_test("language_names", test_language_names);
	run_test("string_core", test_string_core);
	run_test("string_extended", test_string_extended);
	run_test("body_and_cord", test_body_and_cord);
	run_test("cord_extended", test_cord_extended);
	run_test("charsets", test_charsets);
	run_test("charset_extended", test_charset_extended);
	run_test("replace_fast_paths", test_replace_fast_paths);
	run_test("base64_fast_paths", test_base64_fast_paths);
	run_test("charset_calc_lengths", test_charset_calc_lengths);
	run_test("taint_and_languages", test_taint_and_languages);
	run_test("languages_invariants", test_languages_invariants);
	run_test("language_operations", test_language_operations);
	run_test("security_oracle", test_security_oracle);
	run_test("security_oracle_extended", test_security_oracle_extended);
	run_test("untaint_client_charsets", test_untaint_client_charsets);
	run_test("untaint_html_uri_as_is_batch", test_untaint_html_uri_as_is_batch);
	run_test("untaint_utf8_buffered_paths", test_untaint_utf8_buffered_paths);
	run_test("taint_conversion", test_taint_conversion);
	run_test("nul_contract", test_nul_contract);
	run_test("unescape_nul", test_unescape_nul);
	run_test("escape_fast_paths", test_escape_fast_paths);
	run_test("transcode_and_unescape_fast_paths", test_transcode_and_unescape_fast_paths);
	run_test("shared_data_and_state", test_shared_data_and_state);
	run_test("shared_data_and_state_extended", test_shared_data_and_state_extended);
	run_test("utf8_matrix_and_caches", test_utf8_matrix_and_caches);
	run_test("length_utf8_ascii_scan", test_length_utf8_ascii_scan);
	run_test("utf8_position_fast_paths", test_utf8_position_fast_paths);
	run_test("utf8_truncated_bounds", test_utf8_truncated_bounds);
	run_test("more_languages_and_whitespace", test_more_languages_and_whitespace);
	TEST_DONE("apus string core");
}
