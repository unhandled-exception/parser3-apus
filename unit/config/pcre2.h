/** Минимальные объявления PCRE2 для автономной цели строкового ядра.
	Цель не использует PCRE2; заголовки Parser3 включают pcre2.h только для
	объявлений regex, которые в эту цель не линкуются. */

#ifndef APUS_UNIT_PCRE2_H
#define APUS_UNIT_PCRE2_H

#define PCRE2_ERROR_UTF8_ERR1 (-3)
#define PCRE2_ERROR_UTF8_ERR2 (-4)
#define PCRE2_ERROR_UTF8_ERR3 (-5)
#define PCRE2_ERROR_UTF8_ERR4 (-6)
#define PCRE2_ERROR_UTF8_ERR5 (-7)
#define PCRE2_ERROR_UTF8_ERR6 (-8)
#define PCRE2_ERROR_UTF8_ERR7 (-9)
#define PCRE2_ERROR_UTF8_ERR8 (-10)
#define PCRE2_ERROR_UTF8_ERR9 (-11)
#define PCRE2_ERROR_UTF8_ERR10 (-12)
#define PCRE2_ERROR_UTF8_ERR11 (-13)
#define PCRE2_ERROR_UTF8_ERR12 (-14)
#define PCRE2_ERROR_UTF8_ERR13 (-15)
#define PCRE2_ERROR_UTF8_ERR14 (-16)
#define PCRE2_ERROR_UTF8_ERR15 (-17)
#define PCRE2_ERROR_UTF8_ERR16 (-18)
#define PCRE2_ERROR_UTF8_ERR17 (-19)
#define PCRE2_ERROR_UTF8_ERR18 (-20)
#define PCRE2_ERROR_UTF8_ERR19 (-21)
#define PCRE2_ERROR_UTF8_ERR20 (-22)
#define PCRE2_ERROR_UTF8_ERR21 (-23)
#define PCRE2_ERROR_BADUTFOFFSET (-36)
#define PCRE2_ERROR_NOMATCH (-1)
#define PCRE2_UTF 0x00080000u
#define PCRE2_UCP 0x00020000u
#define PCRE2_EXTENDED 0x00000080u
#define PCRE2_NO_UTF_CHECK 0x40000000u
#define PCRE2_NOTEMPTY_ATSTART 0x00000001u
#define PCRE2_INFO_SIZE 4
#define PCRE2_CASELESS 0x00000008u
#define PCRE2_DOTALL 0x00000020u
#define PCRE2_MULTILINE 0x00000400u
#define PCRE2_UNGREEDY 0x00004000u
#define PCRE2_DOLLAR_ENDONLY 0x00000010u
typedef struct pcre2_real_general_context pcre2_general_context;
typedef struct pcre2_real_compile_context pcre2_compile_context;
typedef struct pcre2_real_match_context pcre2_match_context;
typedef struct pcre2_real_match_data pcre2_match_data;
typedef struct pcre2_real_code pcre2_code;
#if defined(_MSC_VER) && !defined(__cplusplus)
#define APUS_PCRE2_INLINE __inline
#else
#define APUS_PCRE2_INLINE inline
#endif
static APUS_PCRE2_INLINE void pcre2_code_free(pcre2_code *p) { (void)p; }
static APUS_PCRE2_INLINE void pcre2_match_data_free(pcre2_match_data *p) { (void)p; }
static APUS_PCRE2_INLINE void pcre2_match_context_free(pcre2_match_context *p) { (void)p; }
static APUS_PCRE2_INLINE void pcre2_compile_context_free(pcre2_compile_context *p) { (void)p; }
static APUS_PCRE2_INLINE int pcre2_pattern_info(const pcre2_code *p, int what, void *out) { (void)p; (void)what; (void)out; return 0; }
#undef APUS_PCRE2_INLINE

#endif
