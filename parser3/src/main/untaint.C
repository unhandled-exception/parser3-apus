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

extern "C" { // author forgot to do that
#include "../lib/cord/include/ec.h"
}

#include "pa_sql_connection.h"

// defines

// 256-bit byte-class masks for untaint languages.
// Bit 0 is included where the old strchr-based checks escaped NUL too.
// Keeping these masks in sync with escape_*_special() is part of the taint contract.
static const uint64_t html_special_bits[4]={ 0x500000C400000000ULL, 0, 0, 0 }; // & > < " '
static const uint64_t xml_special_bits[4]={ 0x500000C4FFFFD9FFULL, 0, 0, 0 }; // html + control bytes except \t \n \r
static const uint64_t js_special_bits[4]={ 0x500000C400002400ULL, 0x0000000010000000ULL, 0, 0x8000000400000000ULL }; // \n \r " ' < > & \ 0xE2 0xFF
static const uint64_t json_special_bits[4]={ 0x00008004FFFFFFFFULL, 0x0000000010000000ULL, 0, 0x0000000400000000ULL }; // control bytes, " \ / and 0xE2
static const uint64_t http_header_special_bits[4]={ 0x0000000000002400ULL, 0, 0, 0 }; // \n \r
static const uint64_t file_spec_special_bits[4]={ 0xD400040400000001ULL, 0x1000000000000000ULL, 0, 0 }; // NUL, * ? " < > | :
static const uint64_t regex_special_bits[4]={ 0x80006F1000000001ULL, 0x3800000078000000ULL, 0, 0 }; // NUL, \ ^ $ . [ ] | ( ) ? * + { } -
static const uint64_t parser_code_special_bits[4]={ 0x0C00031C00000001ULL, 0x2800000068000001ULL, 0, 0 }; // NUL, ^ $ ; @ ( ) [ ] { } : # "
static const uint64_t uri_special_bits[4]={ 0xFC001BFFFFFFFFFFULL, 0xF800000178000001ULL, 0xFFFFFFFFFFFFFFFFULL, 0xFFFFFFFFFFFFFFFFULL }; // everything except alnum and _ - . / *

static inline bool special_in(const uint64_t bits[4], unsigned char c) {
	return (bits[c >> 6] >> (c & 63)) & 1;
}

// Append one byte; with whitespace optimization, consecutive whitespace collapses to the first one.
static inline void append_untaint_char(CORD_ec x, bool optimize, bool& whitespace, char c) {
	bool skip=false;
	if(optimize) switch(c) {
	case ' ': case '\n': case '\t':
		if(whitespace)
			skip=true; /*skipping subsequent*/
		else
			whitespace=true;
		break;
	default:
		whitespace=false;
		break;
	}
	if(!skip) {
		if(x[0].ec_bufptr == x[0].ec_buf + CORD_BUFSZ)
			CORD_ec_flush_buf(x);
		*(x[0].ec_bufptr)++=c;
	}
}

// Append a safe raw fragment without per-byte checks when whitespace optimization is off.
static inline void append_untaint_raw(CORD_ec x, bool optimize, bool& whitespace, const char* s, size_t len) {
	if(!optimize) {
		while(len) {
			size_t avail=(size_t)(x[0].ec_buf + CORD_BUFSZ - x[0].ec_bufptr);
			if(!avail) {
				CORD_ec_flush_buf(x);
				continue;
			}
			size_t take=avail<len ? avail : len;
			memcpy(x[0].ec_bufptr, s, take);
			x[0].ec_bufptr+=take;
			s+=take;
			len-=take;
		}
		return;
	}
	for(; len--; s++)
		append_untaint_char(x, optimize, whitespace, *s);
}

// Appends a NUL-terminated literal; literals reset whitespace state.
static inline void append_untaint_literal(CORD_ec x, bool& whitespace, const char* s) {
	size_t len=strlen(s);
	size_t avail=(size_t)(x[0].ec_buf + CORD_BUFSZ - x[0].ec_bufptr);
	if(len<=avail) {
		memcpy(x[0].ec_bufptr, s, len);
		x[0].ec_bufptr+=len;
	} else
		CORD_ec_append_cord(x, (CORD)s);
	whitespace=false;
}

// Appends two lowercase hex digits through the normal whitespace rules.
static inline void append_untaint_hex(CORD_ec x, bool optimize, bool& whitespace, unsigned char c) {
	append_untaint_char(x, optimize, whitespace, hex_digits[c >> 4]);
	append_untaint_char(x, optimize, whitespace, hex_digits[c & 0x0F]);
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

typedef size_t (*Fragment_special_handler)(Cstr_to_string_body_block_info* info, bool optimize, bool& whitespace,
	unsigned char c, size_t index, size_t chars_after);

/// \u2028 and \u2029 (line/paragraph separators) and the next ones in utf-8 as \u20XX: they end a js string, see bug #1023;
/// other bytes after 0xE2 are not taken here, so the loop escapes them as usual
static size_t escape_u20xx(Cstr_to_string_body_block_info* info, bool optimize, bool& whitespace,
		unsigned char c, size_t index, size_t chars_after) {
	unsigned char c2;
	if(info->charsets && info->charsets->source().isUTF8() && chars_after>=2
		&& (unsigned char)info->body->fetch(index+1)==0x80
		&& (c2=(unsigned char)info->body->fetch(index+2))>=0xA8 && c2<=0xAF) {
		append_untaint_literal(info->result, whitespace, "\\u20");
		append_untaint_hex(info->result, optimize, whitespace, c2-0x80);
		return 2;
	}
	append_untaint_char(info->result, optimize, whitespace, (char)c);
	return 0;
}

static bool append_html_entity(CORD_ec result, bool& whitespace, unsigned char c) {
	switch(c) {
	case '&': append_untaint_literal(result, whitespace, "&amp;"); return true;
	case '>': append_untaint_literal(result, whitespace, "&gt;"); return true;
	case '<': append_untaint_literal(result, whitespace, "&lt;"); return true;
	case '"': append_untaint_literal(result, whitespace, "&quot;"); return true;
	case '\'': append_untaint_literal(result, whitespace, "&apos;"); return true;
	default: return false;
	}
}

static size_t escape_html_special(Cstr_to_string_body_block_info* info, bool, bool& whitespace,
		unsigned char c, size_t, size_t) {
	append_html_entity(info->result, whitespace, c);
	return 0;
}

static size_t escape_xml_special(Cstr_to_string_body_block_info* info, bool optimize, bool& whitespace,
		unsigned char c, size_t, size_t) {
	if(append_html_entity(info->result, whitespace, c))
		return 0;
	// fixing it, so that libxml would not result in fatal error parsing text,
	// though it really violates standard; replace bad char with '!'
	append_untaint_char(info->result, optimize, whitespace, '!');
	whitespace=false;
	return 0;
}

static size_t escape_js_special(Cstr_to_string_body_block_info* info, bool optimize, bool& whitespace,
		unsigned char c, size_t index, size_t chars_after) {
	switch(c) {
	case '\n': append_untaint_literal(info->result, whitespace, "\\n"); break;
	case '"': append_untaint_literal(info->result, whitespace, "\\x22"); break;
	case '\'': append_untaint_literal(info->result, whitespace, "\\x27"); break;
	case '<': append_untaint_literal(info->result, whitespace, "\\x3C"); break;
	case '>': append_untaint_literal(info->result, whitespace, "\\x3E"); break;
	case '&': append_untaint_literal(info->result, whitespace, "\\x26"); break;
	case '\\': append_untaint_literal(info->result, whitespace, "\\\\"); break;
	case 0xFF: append_untaint_literal(info->result, whitespace, "\\\xFF"); break;
	case '\r': append_untaint_literal(info->result, whitespace, "\\r"); break;
	case 0xE2: return escape_u20xx(info, optimize, whitespace, c, index, chars_after);
	}
	return 0;
}

static size_t escape_json_special(Cstr_to_string_body_block_info* info, bool optimize, bool& whitespace,
		unsigned char c, size_t index, size_t chars_after) {
	switch(c) {
	case '\n': append_untaint_literal(info->result, whitespace, "\\n"); break;
	case '"': append_untaint_literal(info->result, whitespace, "\\\""); break;
	case '\\': append_untaint_literal(info->result, whitespace, "\\\\"); break;
	case '/': append_untaint_literal(info->result, whitespace, "\\/"); break;
	case '\t': append_untaint_literal(info->result, whitespace, "\\t"); break;
	case '\r': append_untaint_literal(info->result, whitespace, "\\r"); break;
	case '\b': append_untaint_literal(info->result, whitespace, "\\b"); break;
	case '\f': append_untaint_literal(info->result, whitespace, "\\f"); break;
	case 0xE2: return escape_u20xx(info, optimize, whitespace, c, index, chars_after);
	default:
		append_untaint_literal(info->result, whitespace, "\\u00");
		append_untaint_hex(info->result, optimize, whitespace, c);
		break;
	}
	return 0;
}

static size_t escape_http_header_special(Cstr_to_string_body_block_info* info, bool, bool& whitespace,
		unsigned char, size_t, size_t) {
	append_untaint_literal(info->result, whitespace, " ");
	return 0;
}

static size_t escape_file_spec_special(Cstr_to_string_body_block_info* info, bool optimize, bool& whitespace,
		unsigned char c, size_t index, size_t) {
#ifdef WIN32
	if(c==':' && index==1) { // C:\path
		append_untaint_char(info->result, optimize, whitespace, (char)c);
		return 0;
	}
#else
	(void)index;
#endif
	append_untaint_char(info->result, optimize, whitespace, '_');
	append_untaint_hex(info->result, optimize, whitespace, c);
	return 0;
}

static size_t escape_regex_special(Cstr_to_string_body_block_info* info, bool optimize, bool& whitespace,
		unsigned char c, size_t, size_t) {
	append_untaint_char(info->result, optimize, whitespace, '\\');
	whitespace=false;
	append_untaint_char(info->result, optimize, whitespace, (char)c);
	return 0;
}

static size_t escape_parser_code_special(Cstr_to_string_body_block_info* info, bool optimize, bool& whitespace,
		unsigned char c, size_t, size_t) {
	append_untaint_char(info->result, optimize, whitespace, '^');
	whitespace=false;
	append_untaint_char(info->result, optimize, whitespace, (char)c);
	return 0;
}

// Walks fragment_length characters of the current CORD: safe runs are copied
// in batches, special bytes go through handler; multi-byte u20XX escapes may
// consume extra source characters and restart the current chunk.
static void escape_fragment_chunks(Cstr_to_string_body_block_info* info, size_t fragment_length,
		bool optimize, bool& whitespace, const uint64_t special_bits[4], Fragment_special_handler handler) {
	while(fragment_length) {
		long avail=CORD_pos_chars_left(info->pos);
		if(avail<=0) {
			char c=CORD_pos_fetch(info->pos);
			unsigned char uc=(unsigned char)c;
			if(special_in(special_bits, uc)) {
				size_t index=CORD_pos_to_index(info->pos);
				size_t used=1+handler(info, optimize, whitespace, uc, index, fragment_length-1);
				pa_CORD_pos_advance(info->pos, used);
				fragment_length-=used;
			} else {
				append_untaint_char(info->result, optimize, whitespace, c);
				CORD_next(info->pos);
				fragment_length--;
			}
			continue;
		}
		size_t n=(size_t)avail<fragment_length ? (size_t)avail : fragment_length;
		const char* p=CORD_pos_cur_char_addr(info->pos);
		size_t index=CORD_pos_to_index(info->pos);
		size_t i=0;
		bool restarted=false;
		while(i<n) {
			size_t start=i;
			while(i<n && !special_in(special_bits, (unsigned char)p[i]))
				i++;
			if(i>start)
				append_untaint_raw(info->result, optimize, whitespace, p+start, i-start);
			if(i<n) {
				unsigned char c=(unsigned char)p[i];
				size_t extra=handler(info, optimize, whitespace, c, index+i, fragment_length-i-1);
				if(extra) {
					size_t used=i+1+extra;
					pa_CORD_pos_advance(info->pos, used);
					fragment_length-=used;
					restarted=true;
					break;
				}
				i++;
			}
		}
		if(!restarted) {
			pa_CORD_pos_advance(info->pos, n);
			fragment_length-=n;
		}
	}
}

// Fast path for clean/as-is fragments: with whitespace optimization off,
// whole CORD slices are appended directly; otherwise whitespace rules apply.
static void append_clean_piece(Cstr_to_string_body_block_info* info, size_t fragment_length,
		bool optimize, bool& whitespace) {
	if(!fragment_length)
		return;
	if(!optimize) {
		const String::Body piece=info->body->mid(info->fragment_begin, fragment_length);
		CORD_ec_append_cord(info->result, piece.get_cord());
		pa_CORD_pos_advance(info->pos, fragment_length);
		return;
	}
	while(fragment_length) {
		long avail=CORD_pos_chars_left(info->pos);
		if(avail<=0) {
			append_untaint_char(info->result, optimize, whitespace, CORD_pos_fetch(info->pos));
			CORD_next(info->pos);
			fragment_length--;
			continue;
		}
		size_t n=(size_t)avail<fragment_length ? (size_t)avail : fragment_length;
		append_untaint_raw(info->result, optimize, whitespace, CORD_pos_cur_char_addr(info->pos), n);
		pa_CORD_pos_advance(info->pos, n);
		fragment_length-=n;
	}
}

// Percent-encodes the already transcoded, NUL-terminated fragment for output charset.
static void escape_uri_output(Cstr_to_string_body_block_info* info, const char* src,
		bool optimize, bool& whitespace) {
	while(*src) {
		const char* start=src;
		while(*src && !special_in(uri_special_bits, (unsigned char)*src))
			src++;
		if(src>start)
			append_untaint_raw(info->result, optimize, whitespace, start, src-start);
		if(*src) {
			unsigned char c=(unsigned char)*src++;
			append_untaint_char(info->result, optimize, whitespace, '%');
			append_untaint_hex(info->result, optimize, whitespace, c);
		}
	}
}

// @todo: replace info->body->mid with something that uses info->pos
int cstr_to_string_body_block(String::Language to_lang, size_t fragment_length, Cstr_to_string_body_block_info* info) {
	bool& whitespace=info->whitespace;
	size_t fragment_end=info->fragment_begin+fragment_length;
	//fprintf(stderr, "%d, %d =%s=\n", to_lang, fragment_length, info->body->cstr());
	
	bool optimize=(to_lang & String::L_OPTIMIZE_BIT)!=0;
	if(!optimize)
		whitespace=false;
		
	switch(to_lang & ~String::L_OPTIMIZE_BIT) {
	case String::L_CLEAN:
	case String::L_TAINTED:
	case String::L_AS_IS:
		// clean piece

		// tainted piece, but undefined untaint language
		// for VString.as_double of tainted values
		// for ^process{body} evaluation

		// tainted, untaint language: as-is
		append_clean_piece(info, fragment_length, optimize, whitespace);
		break;
	case String::L_FILE_SPEC:
		// tainted, untaint language: file [name]
		escape_fragment_chunks(info, fragment_length, optimize, whitespace,
			file_spec_special_bits, escape_file_spec_special);
		break;
	case String::L_URI:
		// tainted, untaint language: uri
		{
			const char *fragment_str=info->body->mid(info->fragment_begin, fragment_length).cstr();
			// skip source [we use recoded version]
			pa_CORD_pos_advance(info->pos, fragment_length);
			String::C output(fragment_str, fragment_length);
			if(info->charsets)
				output=Charset::transcode(output, info->charsets->source(), info->charsets->client());

			escape_uri_output(info, output.str, optimize, whitespace);
		}
		break;
	case String::L_HTTP_HEADER:
		// tainted, untaint language: http-field-content-text
		escape_fragment_chunks(info, fragment_length, optimize, whitespace,
			http_header_special_bits, escape_http_header_special);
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

			append_untaint_literal(info->result, whitespace,
				pa_mail_header_encode(String::C(mail_ptr, mail_size), info->charsets->source(), 0)); // the bytes are in the source charset
		} else
			append_clean_piece(info, fragment_length, optimize, whitespace);
		break;
	case String::L_SQL:
		// tainted, untaint language: sql
		if(info->connection) {
			const char *fragment_str=info->body->mid(info->fragment_begin, fragment_length).cstr();
			// skip source [we use recoded version]
			pa_CORD_pos_advance(info->pos, fragment_length);

			append_untaint_literal(info->result, whitespace, info->connection->quote(fragment_str, fragment_length));
		} else {
			info->exception="untaint in SQL language failed - no connection specified";
			info->fragment_begin=fragment_end;
			return 1; // stop processing. can't throw exception here
		}
		break;
	case String::L_JS:
		// quotes, < > & as \xXX: safe both inside <script> and in a quoted html attribute
		escape_fragment_chunks(info, fragment_length, optimize, whitespace,
			js_special_bits, escape_js_special);
		break;
	case String::L_XML:
		// [2]    Char    ::=    #x9 | #xA | #xD | [#x20-#xD7FF] | [#xE000-#xFFFD] | [#x10000-#x10FFFF] 
		escape_fragment_chunks(info, fragment_length, optimize, whitespace,
			xml_special_bits, escape_xml_special);
		break;
	case String::L_HTML:
		escape_fragment_chunks(info, fragment_length, optimize, whitespace,
			html_special_bits, escape_html_special);
		break;
	case String::L_REGEX:
		// tainted, untaint language: regex
		escape_fragment_chunks(info, fragment_length, optimize, whitespace,
			regex_special_bits, escape_regex_special);
		break;
	case String::L_JSON:
		// tainted, untaint language: json <http://json.org/>
		// escape '"' '\' '/' '\n' '\t' '\r' '\b' '\f' chars and escape chars as \uXXXX if output charset != UTF-8
		{
			if(info->charsets==NULL || info->charsets->client().isUTF8()){
				// escaping to \uXXXX is not needed
				escape_fragment_chunks(info, fragment_length, optimize, whitespace,
					json_special_bits, escape_json_special);
			} else {
				const char *fragment_str=info->body->mid(info->fragment_begin, fragment_length).cstr();
				// skip source [we use recoded version]
				pa_CORD_pos_advance(info->pos, fragment_length);
				append_untaint_literal(info->result, whitespace,
					Charset::escape_JSON(String::C(fragment_str, fragment_length), info->charsets->source()).str);
			}
		}
		break;
	case String::L_HTTP_COOKIE:
		// tainted, untaint language: cookie (3.3.0 and higher: %uXXXX in UTF-8)
		if(info->charsets) {
			const char *fragment_str=info->body->mid(info->fragment_begin, fragment_length).cstr();
			// skip source [we use recoded version]
			pa_CORD_pos_advance(info->pos, fragment_length);
			append_untaint_literal(info->result, whitespace,
				Charset::escape(String::C(fragment_str, fragment_length), info->charsets->source()).str);
		} else
			append_clean_piece(info, fragment_length, optimize, whitespace);
		break;
	case String::L_PARSER_CODE:
		// for auto-untaint in process
		escape_fragment_chunks(info, fragment_length, optimize, whitespace,
			parser_code_special_bits, escape_parser_code_special);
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
