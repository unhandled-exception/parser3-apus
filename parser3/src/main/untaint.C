/** @file
	Parser: String class part: untaint mechanizm.

	Copyright (c) 2001-2026 Art. Lebedev Studio (https://www.artlebedev.com)
	Authors: Konstantin Morshnev <moko@design.ru>, Alexandr Petrosian <paf@design.ru>
*/

volatile const char * IDENT_UNTAINT_C="$Id: untaint.C,v 1.187 2026/12/25 03:23:44 moko Exp $";


#include "pa_string.h"
#include "pa_hash.h"
#include "pa_exception.h"
#include "pa_table.h"
#include "pa_globals.h"
#include "pa_dictionary.h"
#include "pa_common.h"
#include "pa_charset.h"
#include "pa_request_charsets.h"
#include "pa_threads.h"

extern "C" { // author forgot to do that
#include "../lib/cord/include/ec.h"
}

#include "pa_sql_connection.h"

// defines

inline void ec_append_raw(CORD_ec& result, char c) {
	if(result[0].ec_bufptr == result[0].ec_buf + CORD_BUFSZ)
		CORD_ec_flush_buf(result);
	*(result[0].ec_bufptr++)=c;
}

#define ec_append_bytes(result, data, length) \
	{ \
		const char* ec_data=(data); \
		size_t ec_left=(length); \
		while(ec_left) { \
			size_t ec_avail=(size_t)((result)[0].ec_buf + CORD_BUFSZ - (result)[0].ec_bufptr); \
			if(!ec_avail) { \
				CORD_ec_flush_buf(result); \
				ec_avail=CORD_BUFSZ; \
			} \
			size_t ec_chunk=ec_left<ec_avail?ec_left:ec_avail; \
			memcpy((result)[0].ec_bufptr, ec_data, ec_chunk); \
			(result)[0].ec_bufptr+=ec_chunk; \
			ec_data+=ec_chunk; \
			ec_left-=ec_chunk; \
		} \
	}

#undef CORD_ec_append
// redefining to intercept flushes and implement whitespace optimization
// of all consequent white space chars leaving only first one
#define CORD_ec_append(x, c) \
    {  \
	bool skip=false; \
	if(optimize) switch(c) { \
	case ' ': case '\n': case '\t': \
		if(whitespace) \
			skip=true; /*skipping subsequent*/ \
		else \
			whitespace=true; \
		break; \
	default: \
		whitespace=false; \
		break; \
	} \
	if(!skip) \
		ec_append_raw(x, c); \
    }

#define escape_fragment(action) \
	for(; fragment_length--; CORD_next(info->pos)) { \
		char c=CORD_pos_fetch(info->pos); \
		action \
	}

#define encode(need_encode_func, prefix, otherwise)  \
	if(need_encode_func(c)) { \
		CORD_ec_append(info->result, prefix); \
		to_hex(c); \
	} else \
		CORD_ec_append(info->result, otherwise);

#define to_hex(c) \
	{ \
		CORD_ec_append(info->result, hex_digits[((unsigned char)c) >> 4]); \
		CORD_ec_append(info->result, hex_digits[((unsigned char)c) & 0x0F]); \
	}

#define to_char(c)  { CORD_ec_append(info->result, c); whitespace=false; }
#define to_string(s)  { const char* literal=(s); if(literal) ec_append_bytes(info->result, literal, strlen(literal)); whitespace=false; }
#define _default CORD_ec_append(info->result, c)

inline bool need_file_encode(unsigned char c){
	// russian letters and space ENABLED
	// encoding only these...
	return strchr(
			"*?\"<>|"
			":" // on windows it is also a file stream; '\' is a path separator everywhere since #1300
			, c)!=0;
}

#ifdef WIN32
#define is_drive_colon(c) (c==':' && CORD_pos_to_index(info->pos)==1) // C:\path
#else
#define is_drive_colon(c) false
#endif

inline bool whitespace_ascii(unsigned char c) {
	return c==' ' || c=='\n' || c=='\t';
}

inline bool html_special_ascii(unsigned char c) {
	return c=='\0' || c=='&' || c=='>' || c=='<' || c=='"' || c=='\'';
}

inline bool uri_safe_ascii(unsigned char c) {
	return pa_isalnum(c) || c=='_' || c=='-' || c=='.' || c=='/' || c=='*';
}

inline bool need_uri_encode(unsigned char c){
	return !uri_safe_ascii(c);
}

inline bool need_regex_escape(unsigned char c){
	return strchr("\\^$.[]|()?*+{}-", c)!=0;
}

inline bool need_parser_code_escape(unsigned char c){
	return strchr("^$;@()[]{}:#\"", c)!=0;
}

// String

/*
HTTP-header    = field-name ":" [ field-value ] CRLF

field-name     = token
field-value    = *( field-content | LWS )

field-content  = <the OCTETs making up the field-value
                        and consisting of either *TEXT or combinations
                        of token, tspecials, and quoted-string>


token          = 1*<any CHAR except CTLs or tspecials>
word           = token | quoted-string
quoted-string  = ( <"> *(qdtext | quoted-pair ) <"> )
qdtext         = <any TEXT except <">>
quoted-pair    = "\" CHAR

OCTET          = <any 8-bit sequence of data>
CHAR           = <any US-ASCII character (octets 0 - 127)>

tspecials      = "(" | ")" | "<" | ">" | "@"
               | "," | ";" | ":" | "\" | <">
               | "/" | "[" | "]" | "?" | "="
               | "{" | "}" | SP | HT

SP             = <US-ASCII SP, space (32)>
HT             = <US-ASCII HT, horizontal-tab (9)>

LWS            = [CRLF] 1*( SP | HT )
TEXT           = <any OCTET except CTLs, but including LWS>
CTL            = <any US-ASCII control character (octets 0 - 31) and DEL (127)>


  if(strchr("()<>@,;:\\\"/[]?={} \t", *ptr))
*/
inline bool need_quote_http_header(const char* ptr, size_t size) {
	for(; size--; ptr++)
		if(strchr(";\\\"= \t" /* excluded ()<>@, :/ ? []{} */, *ptr))
			return true;
	return false;
}

#ifndef DOXYGEN
struct Append_fragment_info {
	String::Language lang;
	String::Languages* dest_languages;
	size_t dest_body_plan_length;
};
#endif
int append_fragment_optimizing(char alang, size_t asize, Append_fragment_info* info) {
	const String::Language lang=(String::Language)(unsigned char)alang;
	// main idea here:
	// tainted piece would get OPTIMIZED bit from 'lang'
	// clean piece would be marked OPTIMIZED manually
	// pieces with determined languages [not tainted|clean] would retain theirs langs
	info->dest_languages->append(info->dest_body_plan_length, 
		lang==String::L_TAINTED?
			info->lang
			:lang==String::L_CLEAN?
				(String::Language)(String::L_CLEAN|String::L_OPTIMIZE_BIT) // ORing with OPTIMIZED flag
				:lang,
		asize);
	info->dest_body_plan_length+=asize;

	return 0; // 0=continue
}
int append_fragment_nonoptimizing(char alang, size_t asize, Append_fragment_info* info) {
	const String::Language lang=(String::Language)(unsigned char)alang;
	// The core idea: tainted pieces got marked with context's lang
	info->dest_languages->append(info->dest_body_plan_length, 
		lang==String::L_TAINTED?
			info->lang
			:lang,
		asize);
	info->dest_body_plan_length+=asize;

	return 0; // 0=continue
}


/** 
	appends to other String without language change
*/

String& String::append_to(String& dest) const {
	if(is_empty())
		return dest;

	// first: fragment infos
	dest.langs.appendHelper(dest.body, langs, body);

	// next: letters
	dest.body<<body;

	ASSERT_STRING_INVARIANT(dest);
	return dest;
}

/** 
	appends to other String,
	marking all tainted pieces of it with @a lang.
	or marking ALL pieces of it with a @a lang when @a forced to,
	and propagating OPTIMIZE language bit.
*/
String& String::append_to(String& dest, Language ilang, bool forced) const {
	if(is_empty())
		return dest;

	// first: fragment infos
	
	if(forced) //forcing passed lang?
		dest.langs.appendHelper(dest.body, ilang, body);
	else {
		if(langs.opt.is_not_just_lang){
			Append_fragment_info info={ilang, &dest.langs, dest.body.length()};
			langs.for_each(body, ilang&L_OPTIMIZE_BIT?
				append_fragment_optimizing
				:append_fragment_nonoptimizing, &info);
		} else {
			Language lang=langs.opt.lang;
			// see append_fragment_* for explanation
			if(ilang&L_OPTIMIZE_BIT){
				dest.langs.appendHelper(dest.body,
					lang==String::L_TAINTED?
						ilang
						:lang==String::L_CLEAN?
							(String::Language)(String::L_CLEAN|String::L_OPTIMIZE_BIT)
							:lang,
					body);
			} else {
				dest.langs.appendHelper(dest.body, lang==String::L_TAINTED ? ilang:lang, body);
			}
		}
	}

	// next: letters
	dest.body<<body;

	ASSERT_STRING_INVARIANT(dest);
	return dest;
}

inline void append_as_is_bytes(CORD_ec& result, bool optimize, bool& whitespace, const char* data, size_t size) {
	const unsigned char* ptr=(const unsigned char*)data;
	const unsigned char* end=ptr+size;
	if(!optimize) {
		whitespace=false;
		ec_append_bytes(result, data, size);
		return;
	}
	while(ptr<end) {
		if(whitespace_ascii(*ptr)) {
			if(!whitespace) {
				ec_append_raw(result, (char)*ptr);
				whitespace=true;
			}
			ptr++;
			continue;
		}
		const unsigned char* run=ptr++;
		while(ptr<end && !whitespace_ascii(*ptr))
			ptr++;
		whitespace=false;
		ec_append_bytes(result, (const char*)run, (size_t)(ptr-run));
	}
}

inline void pa_CORD_pos_advance(CORD_pos pos, size_t n) {
	while(true) {
		long avail=CORD_pos_chars_left(pos);
		if(avail<=0) {
			CORD_next(pos);
			if(!--n)
				break;
		} else if((size_t)avail<n) {
			CORD_pos_advance(pos, avail);
			n-=avail;
		} else { // avail>=n
			CORD_pos_advance(pos, n);
			break;
		}
	}
}

struct Utf8_sequence {
	size_t length;
	bool valid;
};

static bool utf8_continuation_byte(unsigned char c) {
	return (c & 0xC0)==0x80;
}

static Utf8_sequence utf8_next_sequence(const unsigned char* data, size_t available) {
	unsigned char first=data[0];
	if(first<0x80)
		return {1, true};
	if(first>=0xC2 && first<=0xDF) {
		if(available<2)
			return {1, false};
		return utf8_continuation_byte(data[1])
			? Utf8_sequence{2, true}
			: Utf8_sequence{1, false};
	}
	if(first>=0xE0 && first<=0xEF) {
		if(available<2)
			return {1, false};
		unsigned char second=data[1];
		unsigned char min_second=first==0xE0?0xA0:0x80;
		unsigned char max_second=first==0xED?0x9F:0xBF;
		if(second<min_second || second>max_second)
			return {1, false};
		if(available<3)
			return {2, false};
		return utf8_continuation_byte(data[2])
			? Utf8_sequence{3, true}
			: Utf8_sequence{2, false};
	}
	if(first>=0xF0 && first<=0xF4) {
		if(available<2)
			return {1, false};
		unsigned char second=data[1];
		unsigned char min_second=first==0xF0?0x90:0x80;
		unsigned char max_second=first==0xF4?0x8F:0xBF;
		if(second<min_second || second>max_second)
			return {1, false};
		if(available<3)
			return {2, false};
		if(!utf8_continuation_byte(data[2]))
			return {2, false};
		if(available<4)
			return {3, false};
		return utf8_continuation_byte(data[3])
			? Utf8_sequence{4, true}
			: Utf8_sequence{3, false};
	}
	return {1, false};
}

static String::Body sanitize_utf8_fragment(const char* data, size_t length) {
	CORD_ec result;
	CORD_ec_init(result);
	const unsigned char* bytes=(const unsigned char*)data;
	size_t offset=0;
	while(offset<length) {
		Utf8_sequence seq=utf8_next_sequence(bytes+offset, length-offset);
		if(seq.valid) {
			ec_append_bytes(result, data+offset, seq.length);
		} else {
			ec_append_raw(result, '\xEF');
			ec_append_raw(result, '\xBF');
			ec_append_raw(result, '\xBD');
		}
		offset+=seq.length;
	}
	return String::Body(CORD_ec_to_cord(result));
}

#ifndef DOXYGEN
struct Cstr_to_string_body_block_info {
	// input
	String::Language lang;
	SQL_Connection* connection;
	const Request_charsets* charsets;
	const String::Body* body;

	// output
	CORD_ec result;

	// private
	CORD_pos pos;
	size_t fragment_begin;
	bool whitespace;
	const char* exception;
};
#endif

#define fragment_bytes(info, len, holder) \
	(!(info)->fragment_begin && (len)==(info)->body->length() \
		? CORD_to_const_char_star((info)->body->get_cord(), (len)) \
		: ((holder)=(info)->body->mid((info)->fragment_begin, (len)), (holder).cstr()))

static inline bool js_special_ascii(unsigned char c) {
	return c=='\n' || c=='\r' || c=='\0' || c=='"' || c=='\'' || c=='<' || c=='>' || c=='&' || c=='\\';
}

static inline bool json_special_ascii(unsigned char c) {
	return c<0x20 || c=='"' || c=='\\' || c=='/';
}

// при source не в UTF-8 безопасные байты копируются сериями без проверки UTF-8
#define escape_fragment_utf8(action, special) \
	const unsigned char high_limit=validate_utf8 ? 0x80 : 0xFF; \
	for(; ptr<end; ) { \
		if(!optimize) { \
			const unsigned char* run=ptr; \
			while(ptr<end && *ptr<high_limit && !special(*ptr)) \
				ptr++; \
			if(ptr>run) { \
				whitespace=false; \
				ec_append_bytes(info->result, (const char*)run, (size_t)(ptr-run)); \
				continue; \
			} \
		} \
		unsigned char first=*ptr; \
		size_t available=(size_t)(end-ptr); \
		if(validate_utf8 && first>=0x80){ \
			Utf8_sequence seq=utf8_next_sequence(ptr, available); \
			if(seq.valid && first==0xE2 && seq.length==3 && ptr[1]==0x80){ \
				unsigned char c2=ptr[2]; \
				if(c2>=0xA8 && c2<=0xAF){ \
					to_string("\\u20"); \
					to_hex(c2-0x80); \
					ptr+=3; \
					continue; \
				} \
			} \
			if(seq.valid) { \
				whitespace=false; \
				ec_append_bytes(info->result, (const char*)ptr, seq.length); \
				ptr+=seq.length; \
			} else { \
				if(!info->charsets->client().isUTF8()) { \
					to_string("\\uFFFD"); \
				} else { \
					to_string("\xEF\xBF\xBD"); \
				} \
				ptr+=seq.length; \
			} \
			continue; \
		} \
		char c=(char)*ptr++; \
		action \
	}

// @todo: replace info->body->mid with something that uses info->pos
int cstr_to_string_body_block(String::Language to_lang, size_t fragment_length, Cstr_to_string_body_block_info* info) {
	bool& whitespace=info->whitespace;
	size_t fragment_end=info->fragment_begin+fragment_length;
	//fprintf(stderr, "%d, %d =%s=\n", to_lang, fragment_length, info->body->cstr());
	
	bool optimize=(to_lang & String::L_OPTIMIZE_BIT)!=0;
	if(!optimize)
		whitespace=false;
	bool validate_utf8=false;
		
	switch(to_lang & ~String::L_OPTIMIZE_BIT) {
	case String::L_CLEAN:
	case String::L_TAINTED:
	case String::L_AS_IS:
		// clean piece

		// tainted piece, but undefined untaint language
		// for VString.as_double of tainted values
		// for ^process{body} evaluation

		// tainted, untaint language: as-is
		{
			// идём по непрерывным листьям CORD без копирования всего фрагмента
			size_t size=fragment_length;
			while(size) {
				long avail=CORD_pos_chars_left(info->pos);
				if(avail<=0) {
					char c=CORD_pos_fetch(info->pos);
					CORD_next(info->pos);
					append_as_is_bytes(info->result, optimize, whitespace, &c, 1);
					size--;
					continue;
				}
				size_t chunk=(size_t)avail<size?(size_t)avail:size;
				append_as_is_bytes(info->result, optimize, whitespace, CORD_pos_cur_char_addr(info->pos), chunk);
				CORD_pos_advance(info->pos, chunk);
				size-=chunk;
			}
		}
		break;
	case String::L_FILE_SPEC:
		// tainted, untaint language: file [name]
		{
			escape_fragment(
				if(is_drive_colon(c)) { _default; } else
				encode(need_file_encode, '_', c); 
			);
		}
		break;
	case String::L_URI:
		// tainted, untaint language: uri
		{
			String::Body fragment_holder;
			const char* fragment_str=fragment_bytes(info, fragment_length, fragment_holder);
			// skip source [we use recoded version]
			if(fragment_length)
				pa_CORD_pos_advance(info->pos, fragment_length);
			String::C output(fragment_str, fragment_length);
			if(info->charsets)
				output=Charset::transcode(output, info->charsets->source(), info->charsets->client());

			const unsigned char* src=(const unsigned char*)output.str;
			const unsigned char* output_end=src+output.length;
			while(src<output_end) {
				unsigned char c=*src;
				if(c && !need_uri_encode(c)) {
					const unsigned char* run=src++;
					while(src<output_end && *src && !need_uri_encode(*src))
						src++;
					whitespace=false;
					ec_append_bytes(info->result, (const char*)run, (size_t)(src-run));
					continue;
				}
				src++;
				if(!c) {
					to_string("%00");
					continue;
				}
				encode(need_uri_encode, '%', c);
			}
		}
		break;
	case String::L_HTTP_HEADER:
		// tainted, untaint language: http-field-content-text
		escape_fragment(switch(c) {
			case '\n': 
			case '\r': to_string(" ");  break;
			case '\0': to_char('?'); break;
			default: _default; break;
		});
		break;
	case String::L_MAIL_HEADER:
		// tainted, untaint language: mail-header
		// http://www.ietf.org/rfc/rfc2047.txt
		if(info->charsets) {
			size_t mail_size;
			const char *mail_ptr=
				info->body->mid(info->fragment_begin, mail_size=fragment_length).cstr();
			// skip source [we use recoded version]
			pa_CORD_pos_advance(info->pos, mail_size);

			to_string(pa_mail_header_encode(String::C(mail_ptr, mail_size), info->charsets->source(), 0)); // the bytes are in the source charset
		} else {
			escape_fragment(switch(c) {
				case '\0': to_char('?'); break;
				default: _default; break;
			});
		}
		break;
	case String::L_SQL:
		// tainted, untaint language: sql
		if(info->connection) {
			const String::Body fragment=info->body->mid(info->fragment_begin, fragment_length);
			char *fragment_str=pa_strdup(fragment.cstr(), fragment_length);
			for(size_t i=0; i<fragment_length; i++)
				if(!fragment_str[i])
					fragment_str[i]='?';
			// skip source [we use recoded version]
			pa_CORD_pos_advance(info->pos, fragment_length);

			to_string(info->connection->quote(fragment_str, fragment_length));
		} else {
			info->exception="untaint in SQL language failed - no connection specified";
			info->fragment_begin=fragment_end;
			return 1; // stop processing. can't throw exception here
		}
		break;
	case String::L_JS:
		// quotes, < > & as \xXX: safe both inside <script> and in a quoted html attribute
		validate_utf8=info->charsets && info->charsets->source().isUTF8();
		{
			String::Body fragment_holder;
			const char* fragment_str=fragment_bytes(info, fragment_length, fragment_holder);
			const unsigned char* ptr=(const unsigned char*)fragment_str;
			const unsigned char* end=ptr+fragment_length;
			if(fragment_length)
				pa_CORD_pos_advance(info->pos, fragment_length);
			escape_fragment_utf8(switch(c) {
				case '\n': to_string("\\n");  break;
				case '"': to_string("\\x22");  break;
				case '\'': to_string("\\x27");  break;
				case '<': to_string("\\x3C");  break;
				case '>': to_string("\\x3E");  break;
				case '&': to_string("\\x26");  break;
				case '\\': to_string("\\\\");  break;
				case '\xFF': to_string("\\\xFF");  break;
				case '\r': to_string("\\r");  break;
				case '\0': to_string("\\x00");  break;
				default: _default; break;
			}, js_special_ascii);
		}
		break;
	case String::L_XML:
		// [2]    Char    ::=    #x9 | #xA | #xD | [#x20-#xD7FF] | [#xE000-#xFFFD] | [#x10000-#x10FFFF] 
		escape_fragment(switch(c) {
			case '\x20':
			case '\x9':
			case '\xA':
			case '\xD': // this is usually removed on input
				_default; 
				break;
			case '&': to_string("&amp;");  break;
			case '>': to_string("&gt;");  break;
			case '<': to_string("&lt;");  break;
			case '"': to_string("&quot;");  break;
			case '\'': to_string("&apos;");  break;
			default:
				if(((unsigned char)c)<0x20) {
					// fixing it, so that libxml would not result
					// in fatal error parsing text
					// though it really violates standard.
					// to indicate there were an error
					// replace bad char not to it's code, 
					// which we can do,
					// but rather to '!' to show that input were actually
					// invalid.
					// life: shows that MSIE can somehow garble form values
					// so that they contain these chars.
					to_char('!'); 
				} else {
					_default; 
				}
				break;
		});
		break;
	case String::L_HTML:
		{
			// лист читаем до сдвига pos: для function-узла CORD_next перезаписывает буфер
			size_t size=fragment_length;
			while(size) {
				const unsigned char* ptr;
				const unsigned char* end;
				char single;
				size_t chunk;
				long avail=CORD_pos_chars_left(info->pos);
				bool contiguous=avail>0;
				if(!contiguous) {
					single=CORD_pos_fetch(info->pos);
					ptr=(const unsigned char*)&single;
					chunk=1;
				} else {
					chunk=(size_t)avail<size?(size_t)avail:size;
					ptr=(const unsigned char*)CORD_pos_cur_char_addr(info->pos);
				}
				size-=chunk;
				end=ptr+chunk;
				while(ptr<end) {
					unsigned char c=*ptr;
					if(!html_special_ascii(c) && !(optimize && whitespace_ascii(c))) {
						const unsigned char* run=ptr++;
						while(ptr<end && !html_special_ascii(*ptr) && !(optimize && whitespace_ascii(*ptr)))
							ptr++;
						whitespace=false;
						ec_append_bytes(info->result, (const char*)run, (size_t)(ptr-run));
						continue;
					}
					ptr++;
					if(optimize && whitespace_ascii(c)) {
						if(!whitespace) {
							ec_append_raw(info->result, (char)c);
							whitespace=true;
						}
						continue;
					}
					const char* literal=0;
					size_t literal_length=0;
					switch(c) {
						case '&': literal="&amp;"; literal_length=5; break;
						case '>': literal="&gt;"; literal_length=4; break;
						case '<': literal="&lt;"; literal_length=4; break;
						case '"': literal="&quot;"; literal_length=6; break;
						case '\'': literal="&apos;"; literal_length=6; break;
						case '\0': literal="?"; literal_length=1; break;
						default: CORD_ec_append(info->result, (char)c); continue;
					}
					whitespace=false;
					ec_append_bytes(info->result, literal, literal_length);
				}
				if(contiguous)
					CORD_pos_advance(info->pos, chunk);
				else
					CORD_next(info->pos);
			}
		}
		break;
	case String::L_REGEX:
		// tainted, untaint language: regex
		escape_fragment(switch(c) {
			case '\0': to_string("\\?"); break;
			default:
				if(need_regex_escape(c))
					to_char('\\');
				_default;
				break;
		});
		break;
	case String::L_JSON:
		// tainted, untaint language: json <http://json.org/>
		// escape '"' '\' '/' '\n' '\t' '\r' '\b' '\f' chars and escape chars as \uXXXX if output charset != UTF-8
		{
			validate_utf8=info->charsets && info->charsets->source().isUTF8();
			if(info->charsets==NULL || info->charsets->client().isUTF8()){
				// escaping to \uXXXX is not needed
				String::Body fragment_holder;
				const char* fragment_str=fragment_bytes(info, fragment_length, fragment_holder);
				const unsigned char* ptr=(const unsigned char*)fragment_str;
				const unsigned char* end=ptr+fragment_length;
				if(fragment_length)
					pa_CORD_pos_advance(info->pos, fragment_length);
				escape_fragment_utf8(switch((unsigned char)c) {
					case '\n': to_string("\\n");  break;
					case '"' : to_string("\\\""); break;
					case '\\': to_string("\\\\"); break;
					case '/' : to_string("\\/");  break;
					case '\t': to_string("\\t");  break;
					case '\r': to_string("\\r");  break;
					case '\b': to_string("\\b");  break;
					case '\f': to_string("\\f");  break;
					default:
						if((unsigned char)c < 0x20){
							to_string("\\u00");
							to_hex(c);
						} else {
							_default;
						}
						break;
				}, json_special_ascii);
			} else {
				String::Body fragment_holder;
				const char* fragment_str=fragment_bytes(info, fragment_length, fragment_holder);
				// skip source [we use recoded version]
				if(fragment_length)
					pa_CORD_pos_advance(info->pos, fragment_length);
				if(validate_utf8) {
					String::Body sanitized=sanitize_utf8_fragment(fragment_str, fragment_length);
					to_string(Charset::escape_JSON(String::C(sanitized.cstr(), sanitized.length()), info->charsets->source()).str);
				} else {
					to_string(Charset::escape_JSON(String::C(fragment_str, fragment_length), info->charsets->source()).str);
				}
			}
		}
		break;
	case String::L_HTTP_COOKIE:
		// tainted, untaint language: cookie (3.3.0 and higher: %uXXXX in UTF-8)
		if(info->charsets) {
			const char *fragment_str=info->body->mid(info->fragment_begin, fragment_length).cstr();
			// skip source [we use recoded version]
			pa_CORD_pos_advance(info->pos, fragment_length);
			to_string(Charset::escape(String::C(fragment_str, fragment_length), info->charsets->source()).str);
		} else {
			escape_fragment(switch(c) {
				case '\0': to_string("%00"); break;
				default: _default; break;
			});
		}
		break;
	case String::L_PARSER_CODE:
		// for auto-untaint in process
		escape_fragment(switch(c) {
			case '\0': to_char('?'); break;
			default:
				if(need_parser_code_escape(c))
					to_char('^');
				_default;
				break;
		});
		break;
	default: // corrupted ^cache file or memcached value
		info->exception="unknown untaint language";
		info->fragment_begin=fragment_end;
		return 1; // stop processing. can't throw exception here
	}

	info->fragment_begin=fragment_end;

	return 0; // 0=continue
}


String::Body String::cstr_to_string_body_taint(Language lang, SQL_Connection* connection, const Request_charsets *charsets) const {
	if(is_empty())
		return String::Body();

	Cstr_to_string_body_block_info info;
	// input
	info.lang=lang;
	info.connection=connection;
	info.charsets=charsets;
	info.body=&body;
	// output
	CORD_ec_init(info.result);
	// private
	body.set_pos(info.pos, 0);
	info.fragment_begin=0;
	info.exception=0;
	info.whitespace=true;

	cstr_to_string_body_block(lang, length(), &info);

	if(info.exception)
		throw Exception(0,
			0,
			info.exception);

	return String::Body(CORD_ec_to_cord(info.result));
}

int cstr_to_string_body_block_untaint(char alang, size_t fragment_length, Cstr_to_string_body_block_info* info){
	const String::Language lang=(String::Language)(unsigned char)alang;
	// see append_fragment_* for explanation
	if(info->lang&String::L_OPTIMIZE_BIT)
		return cstr_to_string_body_block(
			lang==String::L_TAINTED?
				info->lang
				:lang==String::L_CLEAN?
					(String::Language)(String::L_CLEAN|String::L_OPTIMIZE_BIT)
					:lang,
			fragment_length, info);
	else
		return cstr_to_string_body_block(lang==String::L_TAINTED ? info->lang:lang, fragment_length, info);
}

String::Body String::cstr_to_string_body_untaint(Language lang, SQL_Connection* connection, const Request_charsets *charsets) const {
	if(is_empty())
		return String::Body();

	Cstr_to_string_body_block_info info;
	// input
	info.lang=lang;
	info.connection=connection;
	info.charsets=charsets;
	info.body=&body;
	// output
	CORD_ec_init(info.result);
	// private
	body.set_pos(info.pos, 0);
	info.fragment_begin=0;
	info.exception=0;
	info.whitespace=true;

	langs.for_each(body, cstr_to_string_body_block_untaint, &info);

	if(info.exception)
		throw Exception(0,
			0,
			info.exception);

	return String::Body(CORD_ec_to_cord(info.result));
}

const char* String::untaint_and_transcode_cstr(Language lang, const Request_charsets *charsets) const {
	if(charsets && &charsets->source() != &charsets->client()){
		// Note: L_URI is allready transcoded during untaint, but transcode does not affect %XX
		return Charset::transcode(cstr_to_string_body_untaint(lang, 0, charsets), charsets->source(), charsets->client()).cstr();
	} else
		return cstr_to_string_body_untaint(lang, 0, charsets).cstr();
}

class Name2lang_hash: public HashString<String::Language> {
public:
	Name2lang_hash() {
		#define ULN(name, LANG) put(name, (value_type)(String::L_##LANG));
		ULN("clean", CLEAN);
		ULN("as-is", AS_IS);
		ULN("optimized-as-is", AS_IS|String::L_OPTIMIZE_BIT);
		ULN("file-spec", FILE_SPEC);
		ULN("http-header", HTTP_HEADER);
		ULN("mail-header", MAIL_HEADER);
		ULN("uri", URI);
		ULN("sql", SQL);
		ULN("js", JS);
		ULN("xml", XML);
		ULN("optimized-xml", XML|String::L_OPTIMIZE_BIT);
		ULN("html", HTML);
		ULN("optimized-html", HTML|String::L_OPTIMIZE_BIT);
		ULN("regex", REGEX);
		ULN("parser-code", PARSER_CODE);
		ULN("json", JSON);
		#undef ULN
	}

	static Name2lang_hash &instance(){
		SYNCHRONIZED; // guards the first initialization, the next calls only check singleton. Never shut down: the next request needs it
		static Name2lang_hash *singleton=NULL;
		if(!singleton)
			singleton=new Name2lang_hash;
		return *singleton;
	}

};

String::Language String::name2lang(const String& name) {
	Language lang=Name2lang_hash::instance().get(name);
	if(!lang)
		throw Exception(PARSER_RUNTIME, &name, "invalid taint language");
	return lang;
}

const char* String::lang2name(Language lang) {
	for(Name2lang_hash::Iterator i(Name2lang_hash::instance()); i; i.next())
		if(i.value()==lang)
			return i.key().cstr();
	return 0;
}
