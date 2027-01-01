#!/usr/bin/env python3
"""Deterministic differential harness for the Parser3 string core (#767).

The harness generates a synthetic corpus from a fixed seed, builds a Parser3
fixture in a temporary directory, runs two parser3 binaries (base and current)
on the same fixture, compares stdout/stderr/exit code and runs a security
oracle over the emitted escaping results. It is a local gate for optimization
and bug-fix slices; it is intentionally not part of CI.
"""

from __future__ import annotations

import argparse
import base64
import binascii
import collections
import os
import pathlib
import random
import re
import signal
import shutil
import subprocess
import sys
import tempfile
import time

ROOT = pathlib.Path(__file__).resolve().parent.parent
CHARSETS_DIR = ROOT / "parser3" / "etc" / "parser3.charsets"
PROTOCOL_VERSION = b"767"

LANGUAGES = [
    "clean",
    "as-is",
    "optimized-as-is",
    "file-spec",
    "http-header",
    "mail-header",
    "uri",
    "sql",
    "js",
    "xml",
    "optimized-xml",
    "html",
    "optimized-html",
    "regex",
    "parser-code",
    "json",
]

MATRIX_LANGUAGES = [
    "html",
    "optimized-html",
    "xml",
    "optimized-xml",
    "json",
    "js",
    "uri",
    "regex",
    "parser-code",
    "file-spec",
    "http-header",
    "mail-header",
]

CLIENT_LANGUAGES = [
    "html",
    "xml",
    "json",
    "js",
    "uri",
    "file-spec",
    "http-header",
    "mail-header",
]
CHARSETS = [
    ("UTF-8", None),
    ("ISO-8859-1", None),
    ("windows-1250", "windows-1250.cfg"),
    ("windows-1251", "windows-1251.cfg"),
    ("windows-1254", "windows-1254.cfg"),
    ("windows-1257", "windows-1257.cfg"),
    ("koi8-r", "koi8-r.cfg"),
    ("koi8-u", "koi8-u.cfg"),
    ("cp866", "cp866.cfg"),
    ("x-mac-cyrillic", "x-mac-cyrillic.cfg"),
]

CHARSET_CODECS = {
    "UTF-8": "utf-8",
    "ISO-8859-1": "latin-1",
    "windows-1250": "cp1250",
    "windows-1251": "cp1251",
    "windows-1254": "cp1254",
    "windows-1257": "cp1257",
    "koi8-r": "koi8-r",
    "koi8-u": "koi8-u",
    "cp866": "cp866",
    "x-mac-cyrillic": "mac_cyrillic",
}

CLIENT_CHARSET_INDICES = [
    next(i for i, (name, _) in enumerate(CHARSETS) if name == "windows-1251"),
    next(i for i, (name, _) in enumerate(CHARSETS) if name == "koi8-r"),
]

FIXED_TEXT_CASES = [
    ("empty", b""),
    ("ascii", b"abc XYZ 0123"),
    ("cyrillic", "Привет, мир!".encode("utf-8")),
    ("danger", b"<>&\"'\\\n\r\t;@()[]{}:#`"),
    ("controls", bytes(range(1, 32))),
    ("all_nonzero", bytes(range(1, 256))),
    ("malformed_trunc2", b"\xD0"),
    ("malformed_trunc3", b"\xE2\x80"),
    ("malformed_trunc4", b"\xF0\x9F\x98"),
    ("malformed_surrogate", b"\xED\xA0\x80"),
    ("malformed_overlong", b"\xC0\x80"),
    ("malformed_legacy5", b"\xF8\x88\x80\x80\x80"),
    ("malformed_legacy6", b"\xFC\x84\x80\x80\x80\x80"),
    ("malformed_ffff", b"\xEF\xFF\xFF"),
    ("ff_only", b"\xFF"),
    ("u2028_u2029", b"\xE2\x80\xA8\xE2\x80\xA9"),
    ("cord_headers", b"x\x01y\x03z\x01\x03\x01\x03"),
    ("nul_mid", b"A\0B"),
    ("nul_lead", b"\0ABC"),
    ("nul_tail", b"A\0"),
    ("nul_only", b"\0"),
    ("all_bytes", bytes(range(256))),
    ("nul_invalid", b"A\0\xFFB"),
    ("long_pattern", b"0123456789abcdef" * 64),
]

MATRIX_SAMPLE = "Привет <tag>&\"'\\\n\t".encode("utf-8")

PATH_MODES = ["none", "min", "default", "max"]

# Expected error probes (tag -> (type or None, comment substring or None)).
EXPECTED_ERRORS = {
    "err_invalid_taint": ("parser.runtime", "invalid taint language"),
    "err_taint_ctor": ("parser.runtime", "invalid taint language"),
    "err_unknown_charset": ("parser.runtime", "unknown charset"),
    "err_sql_no_conn": ("", "untaint in SQL language failed - no connection specified"),
    "err_base64_nul": ("parser.runtime", "Invalid \\x00 character found while decoding to string"),
    "err_unescape_mode": ("parser.runtime", "is an invalid mode, must be either 'js' or 'uri'"),
}


class HarnessError(Exception):
    pass


def pct(data: bytes) -> str:
    return "".join(f"%{byte:02X}" for byte in data)


def hex_preview(data: bytes, limit: int = 160) -> str:
    out = data[:limit].hex()
    if len(data) > limit:
        out += "..."
    return out


def build_corpus(seed: int, random_cases: int) -> list[dict]:
    cases = []
    for name, data in FIXED_TEXT_CASES:
        cases.append({"id": len(cases), "name": name, "data": data})
    rng = random.Random(seed)
    lengths = [1, 2, 3, 5, 8, 13, 21, 34, 55, 89, 144, 233]
    for index in range(random_cases):
        length = lengths[index % len(lengths)]
        data = bytes(rng.randint(1, 255) for _ in range(length))
        cases.append({"id": len(cases), "name": f"random-{index}", "data": data})
    return cases


def write_workdir(work: pathlib.Path, cases: list[dict]) -> None:
    work.mkdir(parents=True, exist_ok=True)
    (work / "inputs").mkdir()
    (work / "esc").mkdir()
    (work / "enc").mkdir()
    (work / "charsets").mkdir()
    (work / "saved").mkdir()
    for case in cases:
        raw = case["data"]
        (work / "inputs" / f"{case['id']:04d}.bin").write_bytes(raw)
        (work / "esc" / f"{case['id']:04d}.txt").write_text(pct(raw), encoding="ascii")
    (work / "enc" / "bytes_32_255.txt").write_text(pct(bytes(range(32, 256))), encoding="ascii")
    (work / "enc" / "sample.txt").write_text(pct(MATRIX_SAMPLE), encoding="ascii")
    for _, cfg in CHARSETS:
        if cfg:
            shutil.copyfile(CHARSETS_DIR / cfg, work / "charsets" / cfg)
    auto = ["@conf[filespec]", "$confdir[^file:dirname[$filespec]]", "$CHARSETS["]
    entries = []
    for name, cfg in CHARSETS:
        if cfg:
            entries.append(f"\t$.{name}[$confdir/charsets/{cfg}]")
    auto.extend(entries)
    auto.append("]")
    auto.append("$TAINTED-FILE-PATH-SAFETY[$env:DIFF_PATH_SAFETY]")
    (work / "auto.p").write_text("\n".join(auto) + "\n", encoding="utf-8")


def table_literal(rows: list[tuple]) -> str:
    header = "\t".join(rows[0])
    body = ["\t".join(str(v) for v in row) for row in rows[1:]]
    return "^table::create{" + header + "\n" + "\n".join(body) + "\n}"


def op(tag: str, expr: str) -> str:
    return f"^op[{tag}]{{{expr}}}"


def oracle_op(tag: str, lang: str, in_b64: str, expr: str) -> str:
    return f"^oracle-op[{tag};{lang};{in_b64}]{{{expr}}}"


HELPER_METHODS = r"""
@op[tag;jCode]
^try{
$v[$jCode]
$v[$v]
$f[^file::create[binary;emit.bin;$v]]
RESULT	${tag}	B64:^f.base64[$.wrap(false)]|
}{
$exception.handled(true)
$v[$exception.type]
$v[$v]
$f[^file::create[binary;emit.bin;$v]]
RESULT	${tag}.err.type	B64:^f.base64[$.wrap(false)]|
$v[$exception.source]
$v[$v]
$f[^file::create[binary;emit.bin;$v]]
RESULT	${tag}.err.source	B64:^f.base64[$.wrap(false)]|
$v[$exception.comment]
$v[$v]
$f[^file::create[binary;emit.bin;$v]]
RESULT	${tag}.err.comment	B64:^f.base64[$.wrap(false)]|
}
@oracle-op[tag;lang;inb64;jCode]
^try{
$v[$jCode]
$v[$v]
$f[^file::create[binary;emit.bin;$v]]
ORACLE	${tag}	${lang}	B64:${inb64}	OK	B64:^f.base64[$.wrap(false)]	B64:|
}{
$exception.handled(true)
$v[$exception.type]
$v[$v]
$tf[^file::create[binary;emit.bin;$v]]
$v[$exception.comment]
$v[$v]
$cf[^file::create[binary;emit.bin;$v]]
ORACLE	${tag}	${lang}	B64:${inb64}	ERR	B64:^tf.base64[$.wrap(false)]	B64:^cf.base64[$.wrap(false)]|
}
@match-count[tag;s]
^try{
$m[^s.match[мир]]
^op[$tag]{^m.count[]}
}{
$exception.handled(true)
$v[$exception.type]
$v[$v]
$f[^file::create[binary;emit.bin;$v]]
RESULT	${tag}.err.type	B64:^f.base64[$.wrap(false)]|
$v[$exception.source]
$v[$v]
$f[^file::create[binary;emit.bin;$v]]
RESULT	${tag}.err.source	B64:^f.base64[$.wrap(false)]|
$v[$exception.comment]
$v[$v]
$f[^file::create[binary;emit.bin;$v]]
RESULT	${tag}.err.comment	B64:^f.base64[$.wrap(false)]|
}
"""


def build_ops_section(cases: list[dict]) -> str:
    n = len(cases)
    lines = ["@sec_ops[]"]
    lines.append(f"^for[ci](0;{n - 1}){{")
    lines += [
        "$id[^ci.format[%04d]]",
        "$raw[^file::load[binary;inputs/${id}.bin]]",
        "$s[$raw.text]",
        "$t[^taint[$s]]",
    ]
    exprs = [
        ("len", "^s.length[]"),
        ("left", "^s.left(3)"),
        ("right", "^s.right(3)"),
        ("mid", "^s.mid(1;4)"),
        ("pos_a", "^s.pos[a]"),
        ("pos_utf", "^s.pos[Привет]"),
        ("pos_offset", "^s.pos[a](1)"),
        ("rpos_a", "^s.rpos[a]"),
        ("lpos_a", "^s.lpos[a]"),
        ("trim", "^s.trim[]"),
        ("trim_left", "^s.trim[left]"),
        ("trim_right", "^s.trim[right]"),
        ("trim_chars", "^s.trim[both; a]"),
        ("upper", "^s.upper[]"),
        ("lower", "^s.lower[]"),
        ("replace", "^s.replace[a;X]"),
        ("replace_miss", "^s.replace[zzz;X]"),
        ("starts", "^if(^s.startswith[abc]){1}{0}"),
        ("ends", "^if(^s.endswith[abc]){1}{0}"),
        ("rempre", "^s.removeprefix[abc]"),
        ("remsuf", "^s.removesuffix[abc]"),
        ("base64", "^s.base64[$.wrap(false)]"),
        ("base64_decode", "^string:base64[^s.base64[$.wrap(false)]]"),
        ("js_escape", "^s.js-escape[]"),
        ("js_unescape", "^string:js-unescape[$s]"),
        ("unescape_uri", "^string:unescape[uri;$s]"),
        ("normalize", "^s.normalize[]"),
        ("idna", "^s.idna[]"),
        ("string_idna", "^string:idna[$s]"),
        ("int", "^s.int[]"),
        ("double", "^s.double[]"),
        ("bool", "^if(^s.bool[]){1}{0}"),
        ("contains", "^if(^s.contains[a]){1}{0}"),
        ("reflect_default", "^reflection:tainting[$t]"),
        ("reflect_html", "^reflection:tainting[^taint[html;$s]]"),
        ("reflect_js", "^reflection:tainting[^taint[js;$s]]"),
        ("concat", "${s}${s}"),
        ("interp", "pre${s}post"),
    ]
    for name, expr in exprs:
        lines.append(op(f"${{id}}_ops_{name}", expr))
    lines += [
        "$parts[^s.split[,;a]]",
        op("${id}_ops_split_count", "^parts.count[]"),
        "^if(^parts.count[] > 0){",
        "$p[$parts.0]",
        op("${id}_ops_split_first", "$p"),
        "}",
        "$ls[^s.lsplit[,]]",
        op("${id}_ops_lsplit_count", "^ls.count[]"),
        "$rs[^s.rsplit[,]]",
        op("${id}_ops_rsplit_count", "^rs.count[]"),
        "$hh[^hash::create[]]",
        "$hh.[$s][v]",
        "$keys[^hh.keys[]]",
        op("${id}_ops_hash_count", "^keys.count[]"),
        op("${id}_ops_hash_keys", "^json:string[$keys]"),
        "^match-count[${id}_ops_match_count;$s]",
        "}",
    ]
    return "\n".join(lines)


def build_taint_section(cases: list[dict]) -> str:
    n = len(cases)
    table_rows = ["idx\tname"] + [f"{i}\t{lang}" for i, lang in enumerate(LANGUAGES)]
    lang_table = table_literal([r.split("\t") for r in table_rows])
    lines = ["@sec_taint[]", f"$langs[{lang_table}]"]
    lines.append(f"^for[ci](0;{n - 1}){{")
    lines += [
        "$id[^ci.format[%04d]]",
        "$ef[^file::load[binary;esc/${id}.txt]]",
        "$ec[$ef.text]",
        "$u[^string:unescape[uri;$ec]]",
        "$t[^taint[$u]]",
        op("${id}_taint_default_reflect", "^reflection:tainting[$t]"),
        "$th[^taint[html;$u]]",
        op("${id}_taint_html_reflect", "^reflection:tainting[$th]"),
        "$tj[^taint[js;$u]]",
        op("${id}_taint_js_reflect", "^reflection:tainting[$tj]"),
        "$mix[pre${th}mid${tj}post]",
        op("${id}_mix_reflect", "^reflection:tainting[$mix]"),
        op("${id}_mix_html", "^apply-taint[html][$mix]"),
        op("${id}_mix_json", "^apply-taint[json][$mix]"),
        op("${id}_mix_uri", "^apply-taint[uri][$mix]"),
        "^langs.menu{",
        "$lang[$langs.name]",
        op("${id}_taint_${lang}_apply", "^apply-taint[$lang][$t]"),
        op("${id}_taint_${lang}_untaint", "^untaint[$lang]{$t}"),
        "}",
        "}",
    ]
    return "\n".join(lines)


def build_oracle_section(cases: list[dict]) -> str:
    n = len(cases)
    table_rows = ["idx\tname"] + [f"{i}\t{lang}" for i, lang in enumerate(LANGUAGES)]
    lang_table = table_literal([r.split("\t") for r in table_rows])
    lines = ["@sec_oracle[]", f"$oracle_langs[{lang_table}]"]
    lines.append(f"^for[ci](0;{n - 1}){{")
    lines += [
        "$id[^ci.format[%04d]]",
        "$raw[^file::load[binary;inputs/${id}.bin]]",
        "$inb64[^raw.base64[$.wrap(false)]]",
        "$ef[^file::load[binary;esc/${id}.txt]]",
        "$ec[$ef.text]",
        "$u[^string:unescape[uri;$ec]]",
        "$uf[^file::create[binary;u.bin;$u]]",
        "$ub64[^uf.base64[$.wrap(false)]]",
        "$t[^taint[$u]]",
        oracle_op("unescape_${id}", "as-is", "$inb64", "$u"),
        "^oracle_langs.menu{",
        "$lang[$oracle_langs.name]",
        oracle_op("oracle_${id}_${lang}_apply", "$lang", "$ub64", "^apply-taint[$lang][$t]"),
        oracle_op("oracle_${id}_${lang}_untaint", "$lang", "$ub64", "^untaint[$lang]{$t}"),
        "}",
        "}",
    ]
    return "\n".join(lines)


def build_errors_section() -> str:
    lines = [
        "@sec_errors[]",
        op("err_invalid_taint", "^apply-taint[no-such][^taint[x]]"),
        op("err_taint_ctor", "^taint[no-such;x]"),
        op("err_unknown_charset", "^string:unescape[uri;abc;$.charset[no-such-charset]]"),
        op("err_sql_no_conn", "^apply-taint[sql][^taint[a'b]]"),
        op("err_unescape_mode", "^string:unescape[no-such;abc]"),
        op("err_base64_nul", "^string:base64[QQBC]"),
        "$ms[Привет, мир!]",
        "$m[^ms.match[мир]]",
        op("fixed_match_count", "^m.count[]"),
        op("fixed_js_escape", "^ms.js-escape[]"),
        op("fixed_js_unescape", "^string:js-unescape[%u041F%u0440%u0438%u0432%u0435%u0442]"),
        op("fixed_unescape_uri", "^string:unescape[uri;A%00B]"),
        "$num[42]",
        op("fixed_format_int", "^num.format[%04d]"),
        "$numf[3.5]",
        op("fixed_format_float", "^numf.format[%.2f]"),
        "$save_s[hello <tag> & \"']",
        op("fixed_save_write", "^save_s.save[saved/probe.txt]"),
        "$sf[^file::load[binary;saved/probe.txt]]",
        "$sfb[^sf.base64[$.wrap(false)]]",
        op("fixed_save_content", "$sfb"),
        op("fixed_string_sql", "^string:sql{select 1}"),
    ]
    return "\n".join(lines)


def build_charsets_section() -> str:
    charset_rows = ["idx\tname"] + [f"{i}\t{name}" for i, (name, _) in enumerate(CHARSETS)]
    lang_rows = ["idx\tname"] + [f"{i}\t{name}" for i, name in enumerate(MATRIX_LANGUAGES)]
    charset_table = table_literal([r.split("\t") for r in charset_rows])
    lang_table = table_literal([r.split("\t") for r in lang_rows])
    lines = [
        "@sec_charsets[]",
        f"$cs_list[{charset_table}]",
        f"$cs_src[{charset_table}]",
        f"$cs_dst[{charset_table}]",
        f"$matrix_langs[{lang_table}]",
        "$encraw[^file::load[binary;enc/bytes_32_255.txt]]",
        "$enc[$encraw.text]",
        "^cs_list.menu{",
        "$cidx[$cs_list.idx]",
        "$cs[$cs_list.name]",
        op("charset_${cidx}_decode", "^apply-taint[as-is][^string:unescape[uri;$enc;$.charset[$cs]]]"),
        "}",
        "$sraw[^file::load[binary;enc/sample.txt]]",
        "$spct[$sraw.text]",
        "^cs_src.menu{",
        "$si[$cs_src.idx]",
        "$src[$cs_src.name]",
        "$request:charset[$src]",
        "^cs_dst.menu{",
        "$di[$cs_dst.idx]",
        "$dst[$cs_dst.name]",
        "$response:charset[$dst]",
        "$s[^string:unescape[uri;$spct;$.charset[UTF-8]]]",
        "$t[^taint[$s]]",
        "$sf[^file::create[binary;s.bin;$s]]",
        "$ib[^sf.base64[$.wrap(false)]]",
        "^matrix_langs.menu{",
        "$li[$matrix_langs.idx]",
        "$lang[$matrix_langs.name]",
        oracle_op("matrix_${si}_${di}_${li}", "$lang", "$ib", "^apply-taint[$lang][$t]"),
        "}",
        "}",
        "}",
        "$request:charset[UTF-8]",
        "$response:charset[UTF-8]",
    ]
    return "\n".join(lines)


def build_client_charsets_section(cases: list[dict]) -> str:
    n = len(cases)
    cs_rows = ["idx\tname"] + [f"{i}\t{CHARSETS[i][0]}" for i in CLIENT_CHARSET_INDICES]
    lang_rows = ["idx\tname"] + [f"{i}\t{name}" for i, name in enumerate(CLIENT_LANGUAGES)]
    cs_table = table_literal([r.split("\t") for r in cs_rows])
    lang_table = table_literal([r.split("\t") for r in lang_rows])
    lines = [
        "@sec_client_charsets[]",
        f"$client_cs[{cs_table}]",
        f"$client_langs[{lang_table}]",
        f"^for[ci](0;{n - 1}){{",
        "$response:charset[UTF-8]",
        "$id[^ci.format[%04d]]",
        "$raw[^file::load[binary;inputs/${id}.bin]]",
        "$ef[^file::load[binary;esc/${id}.txt]]",
        "$ec[$ef.text]",
        "$u[^string:unescape[uri;$ec]]",
        "$uf[^file::create[binary;u.bin;$u]]",
        "$ub64[^uf.base64[$.wrap(false)]]",
        "$t[^taint[$u]]",
        "^client_cs.menu{",
        "$csi[$client_cs.idx]",
        "$cs[$client_cs.name]",
        "$response:charset[$cs]",
        "^client_langs.menu{",
        "$li[$client_langs.idx]",
        "$lang[$client_langs.name]",
        oracle_op("client_${csi}_${id}_${li}", "$lang", "$ub64", "^apply-taint[$lang][$t]"),
        "}",
        "}",
        "}",
        "$response:charset[UTF-8]",
    ]
    return "\n".join(lines)


def build_rope_compact_section() -> str:
    lines = [
        "@sec_rope_compact[]",
        "^memory:auto-compact(0)",
        "$rope[]",
        "^for[i](0;299){$rope[${rope}ab${i}]}",
        op("rope_len", "^rope.length[]"),
        op("rope_mid", "^rope.mid(100;40)"),
        op("rope_pos", "^rope.pos[ab299]"),
        "$head[^rope.left(20)]",
        op("rope_upper_head", "^head.upper[]"),
        "$list[^array::create[]]",
        "^for[i](0;299){",
        "  ^list.push[^taint[html;item-${i}-<tag>]]",
        "  ^if($i%50==0){^memory:compact[]}",
        "}",
        op("list_count", "^list.count[]"),
        "$last[$list.299]",
        op("list_last", "$last"),
        "^memory:auto-compact(0)",
    ]
    return "\n".join(lines)


def build_cookie_section(cases: list[dict]) -> str:
    by_name = {case["name"]: case["id"] for case in cases}
    fallback = cases[0]["id"] if cases else 0
    ids = [by_name.get(name, fallback) for name in ("danger", "cyrillic", "nul_mid")]
    lines = ["@sec_cookie[]", op("cookie_request", "$cookie:diffreq")]
    for n, cid in enumerate(ids):
        lines += [
            f"$efc{n}[^file::load[binary;esc/{cid:04d}.txt]]",
            f"$ecc{n}[$efc{n}.text]",
            f"$uc{n}[^string:unescape[uri;$ecc{n}]]",
            f"$cookie:diff{n}[$.value[$uc{n}] $.expires[session]]",
        ]
    return "\n".join(lines)


def build_main_template(cases: list[dict]) -> str:
    sections = [
        HELPER_METHODS,
        build_ops_section(cases),
        build_taint_section(cases),
        build_oracle_section(cases),
        build_errors_section(),
        build_charsets_section(),
        build_client_charsets_section(cases),
        build_rope_compact_section(),
        build_cookie_section(cases),
        """
@main[]
$request:charset[UTF-8]
$response:charset[UTF-8]
RESULT	meta.protocol	B64:NzY3|
^sec_ops[]
^sec_taint[]
^sec_oracle[]
^sec_errors[]
^sec_charsets[]
^sec_client_charsets[]
^sec_rope_compact[]
^sec_cookie[]
""",
    ]
    return "\n".join(sections)


def build_paths_template(cases: list[dict]) -> str:
    n = len(cases)
    lines = [
        HELPER_METHODS,
        "@main[]",
        "$request:charset[UTF-8]",
        "$response:charset[UTF-8]",
        "RESULT\tmeta.protocol\tB64:NzY3|",
        f"^for[ci](0;{n - 1}){{",
        "$id[^ci.format[%04d]]",
        "$raw[^file::load[binary;inputs/${id}.bin]]",
        "$ef[^file::load[binary;esc/${id}.txt]]",
        "$ec[$ef.text]",
        "$u[^string:unescape[uri;$ec]]",
        "$uf[^file::create[binary;u.bin;$u]]",
        "$ub64[^uf.base64[$.wrap(false)]]",
        "$t[^taint[$u]]",
        oracle_op("path_${id}_fullpath", "file-spec", "$ub64", "^file:fullpath[$t]"),
        oracle_op("path_${id}_apply", "file-spec", "$ub64", "^apply-taint[file-spec][$t]"),
        oracle_op("path_${id}_untaint", "file-spec", "$ub64", "^untaint[file-spec]{$t}"),
        "}",
    ]
    return "\n".join(lines)


def decode_protocol_field(field: bytes) -> bytes:
    if field.startswith(b"B64:"):
        field = field[4:]
    return base64.b64decode(field) if field else b""


def parse_output(stdout: bytes) -> tuple[dict[str, bytes], list[dict], list[bytes], dict[str, bytes]]:
    results: dict[str, bytes] = {}
    oracles: list[dict] = []
    header_lines: list[bytes] = []
    cookies: dict[str, bytes] = {}
    # Parse CGI headers on raw bytes before line splitting so injected CR/LF or
    # non-ASCII cookie bytes cannot be hidden or cause UnicodeEncodeError.
    header_end = stdout.find(b"\r\n\r\n")
    separator = b"\r\n"
    if header_end < 0:
        header_end = stdout.find(b"\n\n")
        separator = b"\n"
    if header_end >= 0:
        header_block = stdout[:header_end]
        header_lines = header_block.split(separator)
        for header in header_lines:
            if header.startswith(b"Set-Cookie:"):
                match = re.match(rb"Set-Cookie:\s*([A-Za-z0-9_.-]+)=([^;]*)", header)
                if match:
                    name = match.group(1).decode("ascii", "replace")
                    if name in cookies:
                        cookies[name] = cookies[name] + b"|duplicate|"
                    else:
                        cookies[name] = match.group(2)
    for raw_line in stdout.splitlines():
        line = raw_line.rstrip(b"\r")
        if line.endswith(b"|"):
            line = line[:-1]
        if line.startswith(b"RESULT\t"):
            parts = line.split(b"\t", 2)
            if len(parts) == 3:
                tag = parts[1].decode("utf-8", "replace")
                try:
                    results[tag] = decode_protocol_field(parts[2])
                except (binascii.Error, ValueError):
                    results[tag] = b"<invalid-base64:" + parts[2] + b">"
        elif line.startswith(b"ORACLE\t"):
            parts = line.split(b"\t")
            if len(parts) >= 6:
                try:
                    record = {
                        "tag": parts[1].decode("utf-8", "replace"),
                        "lang": parts[2].decode("utf-8", "replace"),
                        "input": decode_protocol_field(parts[3]),
                        "status": parts[4].decode("ascii", "replace"),
                        "value": decode_protocol_field(parts[5]),
                        "extra": decode_protocol_field(parts[6]) if len(parts) > 6 else b"",
                    }
                    oracles.append(record)
                except (binascii.Error, ValueError):
                    pass
    return results, oracles, header_lines, cookies


def process_rss_kb(pid: int) -> int:
    try:
        output = subprocess.check_output(
            ["ps", "-o", "rss=", "-p", str(pid)],
            stderr=subprocess.DEVNULL,
            text=True,
        ).strip()
        if not output:
            return 0
        return int(output.split()[0])
    except (OSError, subprocess.SubprocessError, ValueError):
        return 0


def run_binary(binary: pathlib.Path, work: pathlib.Path, template: str, timeout: float,
               memory_mb: int, sanitizer: bool, path_mode: str) -> dict:
    env = {
        "GATEWAY_INTERFACE": "CGI/1.1",
        "REQUEST_METHOD": "GET",
        "SCRIPT_NAME": f"/{template}",
        "PATH_INFO": f"/{template}",
        "PATH_TRANSLATED": str(work / template),
        "DOCUMENT_ROOT": str(work),
        "CGI_PARSER_CONFIG": str(work / "auto.p"),
        "SERVER_SOFTWARE": "diff-parser3",
        "TZ": "Europe/Moscow",
        "LC_ALL": "C",
        "DIFF_PATH_SAFETY": path_mode,
        "HTTP_COOKIE": f"diffreq={pct(b'request <cookie> value')}",
    }
    if sanitizer:
        env["ASAN_OPTIONS"] = "detect_leaks=0:halt_on_error=1:abort_on_error=1"
        env["UBSAN_OPTIONS"] = "halt_on_error=1:print_stacktrace=1"
    started = time.monotonic()
    with tempfile.TemporaryFile() as out_file, tempfile.TemporaryFile() as err_file:
        process = subprocess.Popen(
            [str(binary)],
            cwd=work,
            env=env,
            stdout=out_file,
            stderr=err_file,
            start_new_session=True,
        )
        timed_out = False
        memory_exceeded = False
        deadline = started + timeout
        limit_kb = memory_mb * 1024 if memory_mb > 0 else 0
        while process.poll() is None:
            now = time.monotonic()
            if now >= deadline:
                timed_out = True
                try:
                    os.killpg(os.getpgid(process.pid), signal.SIGKILL)
                except (ProcessLookupError, PermissionError):
                    process.kill()
                break
            if limit_kb and process_rss_kb(process.pid) > limit_kb:
                memory_exceeded = True
                try:
                    os.killpg(os.getpgid(process.pid), signal.SIGKILL)
                except (ProcessLookupError, PermissionError):
                    process.kill()
                break
            time.sleep(min(0.02, max(0.0, deadline - now)))
        process.wait()
        out_file.seek(0)
        err_file.seek(0)
        stdout = out_file.read()
        stderr = err_file.read()
        if timed_out:
            stderr += b"\nTIMEOUT\n"
        if memory_exceeded:
            stderr += b"\nMEMORY-LIMIT\n"
        return {
            "returncode": process.returncode,
            "stdout": stdout,
            "stderr": stderr,
            "timed_out": timed_out,
            "memory_exceeded": memory_exceeded,
        }


# ---------------------------------------------------------------------------
# Security oracle (canonical contract of #766, strict UTF-8 for JS/JSON per #824)
# ---------------------------------------------------------------------------

def decode_utf8_strict(data: bytes) -> str | None:
    try:
        return data.decode("utf-8", "strict")
    except UnicodeDecodeError:
        return None


def valid_json_string(s: str) -> bool:
    i = 0
    while i < len(s):
        ch = s[i]
        if ord(ch) < 0x20 or ch == '"':
            return False
        if ch == "\\":
            i += 1
            if i >= len(s):
                return False
            e = s[i]
            if e == "u":
                if i + 4 >= len(s):
                    return False
                if not all(c in "0123456789abcdefABCDEF" for c in s[i + 1:i + 5]):
                    return False
                i += 4
            elif e not in '"\\/bfnrt':
                return False
        i += 1
    return True


def valid_html_escaped(s: str) -> bool:
    i = 0
    while i < len(s):
        ch = s[i]
        if ch in '<>"\'':
            return False
        if ch == "&":
            rest = s.find(";", i)
            if rest < 0:
                return False
            entity = s[i:rest + 1]
            if entity not in ("&amp;", "&lt;", "&gt;", "&quot;", "&apos;") and not entity.startswith("&#"):
                return False
            i = rest + 1
            continue
        i += 1
    return True


def js_safe(s: str) -> bool:
    i = 0
    while i < len(s):
        ch = s[i]
        code = ord(ch)
        if ch in '<>&"\'' or code in (0x0A, 0x0D):
            return False
        if code == 0x2028 or code == 0x2029:
            return False
        if ch != "\\":
            i += 1
            continue
        i += 1
        if i >= len(s):
            return False
        e = s[i]
        if e in "\\nr":
            i += 1
            continue
        if e == "x":
            if i + 2 >= len(s) or not all(c in "0123456789abcdefABCDEF" for c in s[i + 1:i + 3]):
                return False
            i += 3
            continue
        if e == "u":
            if i + 4 >= len(s) or not all(c in "0123456789abcdefABCDEF" for c in s[i + 1:i + 5]):
                return False
            i += 5
            continue
        return False
    return True


def regex_escaped(s: str) -> bool:
    i = 0
    while i < len(s):
        ch = s[i]
        i += 1
        if ch == "\\":
            if i >= len(s):
                return False
            i += 1
            continue
        if ch in "^$.[]|()?*+{}-":
            return False
    return True


def parser_code_escaped(s: str) -> bool:
    i = 0
    while i < len(s):
        ch = s[i]
        i += 1
        if ch == "^":
            if i >= len(s):
                return False
            i += 1
            continue
        if ch in "$;@()[]{}:#\"":
            return False
    return True


def file_spec_safe_bytes(data: bytes) -> bool:
    for i, byte in enumerate(data):
        if byte in b'*?"<>|':
            return False
        if byte == ord(":"):
            if i == 1 and os.name == "nt":
                continue
            return False
    return True


def http_header_safe(data: bytes) -> bool:
    return b"\r" not in data and b"\n" not in data


def sql_quotes_balanced(data: bytes) -> bool:
    i = 0
    while i < len(data):
        if data[i] != ord("'"):
            i += 1
            continue
        if i + 1 >= len(data) or data[i + 1] != ord("'"):
            return False
        i += 2
    return True


def valid_percent_output(data: bytes, allow_question_mark: bool = False) -> bool:
    safe = "*@-_+./?" if allow_question_mark else "*@-_+./"
    i = 0
    while i < len(data):
        c = data[i]
        if c == ord("%"):
            if i + 2 < len(data) and all(chr(x) in "0123456789abcdefABCDEF" for x in data[i + 1:i + 3]):
                i += 3
                continue
            if i + 5 < len(data) and data[i + 1] == ord("u") and all(
                chr(x) in "0123456789abcdefABCDEF" for x in data[i + 2:i + 6]
            ):
                i += 6
                continue
            return False
        if c > 127 or not (chr(c).isalnum() or chr(c) in safe):
            return False
        i += 1
    return True


def uri_safe(s: str) -> bool:
    i = 0
    while i < len(s):
        ch = s[i]
        code = ord(ch)
        if ch == "%" and i + 2 < len(s) and all(c in "0123456789abcdefABCDEF" for c in s[i + 1:i + 3]):
            i += 3
            continue
        if not (code < 128 and (chr(code).isalnum() or ch in "_-./*")):
            return False
        i += 1
    return True


def base_language(lang: str) -> str:
    if lang in ("optimized-html", "optimized-xml"):
        return lang[len("optimized-") :]
    return lang


def check_escaped_language(base_lang: str, text: str, output: bytes, input_bytes: bytes,
                           lang: str, suffix: str = "") -> str | None:
    if base_lang in ("html", "xml"):
        return None if valid_html_escaped(text) else f"unsafe {lang} escaping{suffix}"
    if base_lang == "json":
        return None if valid_json_string(text) else f"unsafe JSON escaping{suffix}"
    if base_lang == "js":
        return None if js_safe(text) else f"unsafe JS escaping{suffix}"
    if base_lang == "uri":
        return None if uri_safe(text) else f"unsafe URI escaping{suffix}"
    if base_lang == "regex":
        return None if regex_escaped(text) else f"unsafe regex escaping{suffix}"
    if base_lang == "parser-code":
        return None if parser_code_escaped(text) else f"unsafe parser-code escaping{suffix}"
    if base_lang == "file-spec":
        if not file_spec_safe_bytes(output):
            return f"unsafe file-spec escaping{suffix}"
        if len(output) < len(input_bytes):
            return f"file-spec output lost bytes{suffix}"
        if any(b in b'*?"<>|:' for b in input_bytes) and b"_" not in output:
            return f"file-spec special characters are not _XX encoded{suffix}"
        return None
    if base_lang == "http-header":
        return None if http_header_safe(output) else f"unsafe http-header escaping{suffix}"
    if base_lang == "mail-header":
        if not http_header_safe(output) or (not output and input_bytes):
            return f"unsafe mail-header escaping{suffix}"
        return None
    return f"unknown language {lang}"


def check_nul_preservation(lang: str, input_bytes: bytes, output: bytes,
                           allow_nul_replacement: bool = False) -> str | None:
    if b"\x00" not in input_bytes:
        return None
    base_lang = base_language(lang)
    if base_lang == "json":
        escaped = b"\\u0000" in output.lower()
        replaced = (
            allow_nul_replacement
            and output.count(b"?") >= input_bytes.count(b"?") + input_bytes.count(b"\x00")
        )
        if not (escaped or replaced):
            return "NUL is not escaped in JSON output"
    if base_lang == "xml" and b"!" not in output:
        return "NUL is not escaped in XML output"
    if base_lang == "file-spec" and b"_00" not in output:
        return "NUL is not encoded in file-spec output"
    if lang in ("optimized-as-is", "optimized-html", "optimized-xml"):
        def strip_ws(data: bytes) -> bytes:
            return bytes(b for b in data if b not in b" \t\r\n")
        if len(strip_ws(output)) < len(strip_ws(input_bytes)):
            return f"NUL/tail lost in {lang} output"
    elif len(output) < len(input_bytes):
        return f"NUL/tail lost in {lang} output"
    return None


def validate_language(lang: str, input_bytes: bytes, output: bytes,
                      allow_nul_replacement: bool = False) -> str | None:
    if lang in ("as-is", "clean", "tainted"):
        return None if output == input_bytes else f"output differs from input for {lang}"
    if lang == "optimized-as-is":
        def strip_ws(data: bytes) -> bytes:
            return bytes(b for b in data if b not in b" \t\r\n")
        if strip_ws(output) != strip_ws(input_bytes):
            return "optimized-as-is changed non-whitespace data"
        return check_nul_preservation(lang, input_bytes, output, allow_nul_replacement)
    base_lang = base_language(lang)
    if base_lang == "sql":
        return "SQL output is unexpected without connection"
    if base_lang in ("json", "js"):
        text = decode_utf8_strict(output)
        if text is None:
            return f"{base_lang.upper()} output is not valid UTF-8"
    else:
        text = output.decode("utf-8", "surrogateescape")
    result = check_escaped_language(base_lang, text, output, input_bytes, lang)
    if result:
        return result
    return check_nul_preservation(lang, input_bytes, output, allow_nul_replacement)


def validate_path_fullpath(mode: str, input_bytes: bytes, output: bytes) -> str | None:
    if os.name != "nt" and b"\\" in output:
        return "backslash in path output"
    if mode in ("default", "max") and any(b < 0x20 for b in output):
        return "control character in path output"
    if mode == "max":
        rest = output[1:] if output.startswith(b"/") else output
        if b"/" in rest or b".." in rest:
            return "path traversal or separator in max path output"
    if mode == "none" and os.name == "nt" and b"\\" in output:
        return "backslash in none path output"
    return None


def validate_matrix(lang: str, source_cs: str, input_bytes: bytes, output: bytes) -> str | None:
    codec = CHARSET_CODECS[source_cs]
    try:
        text = output.decode(codec, "strict")
    except UnicodeDecodeError:
        return f"output is not valid {source_cs}"
    result = check_escaped_language(
        base_language(lang), text, output, input_bytes, lang, f" ({source_cs})"
    )
    if result:
        return result
    return check_nul_preservation(lang, input_bytes, output)


def validate_oracle_record(record: dict, path_mode: str | None = None) -> str | None:
    tag = record["tag"]
    lang = record["lang"]
    input_bytes = record["input"]
    if record["status"] == "ERR":
        err_type = record["value"].decode("utf-8", "replace")
        err_comment = record["extra"].decode("utf-8", "replace")
        if lang == "sql":
            if err_type == "" and err_comment == "untaint in SQL language failed - no connection specified":
                return None
            return f"unexpected SQL error: {err_type}: {err_comment}"
        return f"unexpected error for {lang}: {err_type}: {err_comment}"
    output = record["value"]
    if tag.startswith("unescape_"):
        if b"\x00" in input_bytes and output != input_bytes:
            return "NUL/tail lost by ^string:unescape"
        return None if output == input_bytes else "unescape changed input"
    if tag.startswith("matrix_"):
        parts = tag.split("_")
        if len(parts) == 4:
            try:
                si, di, li = int(parts[1]), int(parts[2]), int(parts[3])
                source_cs = CHARSETS[si][0]
                matrix_lang = MATRIX_LANGUAGES[li]
                return validate_matrix(matrix_lang, source_cs, input_bytes, output)
            except (ValueError, IndexError):
                return None
        return "malformed matrix tag"
    if tag.startswith("client_"):
        parts = tag.split("_")
        if len(parts) == 4:
            try:
                csi, li = int(parts[1]), int(parts[3])
                if csi >= len(CHARSETS):
                    return "malformed client-charset tag"
                client_lang = CLIENT_LANGUAGES[li]
                allow_replacement = CHARSETS[csi][0] != "UTF-8"
                return validate_language(client_lang, input_bytes, output, allow_replacement)
            except (ValueError, IndexError):
                return None
        return "malformed client-charset tag"
    if tag.startswith("path_"):
        suffix = tag.rsplit("_", 1)[-1]
        if suffix == "fullpath":
            return validate_path_fullpath(path_mode or "default", input_bytes, output)
        return validate_language("file-spec", input_bytes, output)
    if lang == "sql":
        if input_bytes == b"" and output == b"":
            return None
        return None if sql_quotes_balanced(output) else "unbalanced SQL quotes"
    return validate_language(lang, input_bytes, output)


def validate_cookie_headers(cookies: dict[str, bytes], header_lines: list[bytes]) -> list[str]:
    findings = []
    allowed_prefixes = (b"Set-Cookie:", b"Content-Type:", b"Content-Length:", b"Status:")
    for header in header_lines:
        if header and not header.startswith(allowed_prefixes):
            findings.append(f"unexpected CGI header line: {hex_preview(header)!r}")
    for name in ("diff0", "diff1", "diff2"):
        if name not in cookies:
            findings.append(f"cookie {name} missing from Set-Cookie headers")
            continue
        value = cookies[name]
        if b"|duplicate|" in value:
            findings.append(f"duplicate Set-Cookie for {name}")
        elif not valid_percent_output(value, allow_question_mark=(name == "diff2")):
            findings.append(f"unsafe Set-Cookie value for {name}: {value!r}")
    return findings


def validate_error_probes(results: dict[str, bytes]) -> list[str]:
    findings = []
    for tag, (want_type, want_comment) in EXPECTED_ERRORS.items():
        err_type = results.get(tag + ".err.type")
        err_comment = results.get(tag + ".err.comment")
        if err_type is None or err_comment is None:
            findings.append(f"{tag}: expected error was not raised")
            continue
        type_text = err_type.decode("utf-8", "replace")
        comment_text = err_comment.decode("utf-8", "replace")
        if want_type and type_text != want_type:
            findings.append(f"{tag}: error type {type_text!r}, expected {want_type!r}")
        if want_comment and want_comment not in comment_text:
            findings.append(f"{tag}: error comment {comment_text!r} lacks {want_comment!r}")
    return findings


def parse_protocol(results: dict[str, bytes], label: str) -> None:
    if results.get("meta.protocol") != PROTOCOL_VERSION:
        raise HarnessError(f"{label}: parser did not emit protocol {PROTOCOL_VERSION.decode()}")


def parse_non_negative_int(value: str) -> int:
    try:
        parsed = int(value)
    except ValueError as exc:
        raise argparse.ArgumentTypeError(f"must be an integer: {value}") from exc
    if parsed < 0:
        raise argparse.ArgumentTypeError(f"must be non-negative: {value}")
    return parsed


def parse_positive_float(value: str) -> float:
    try:
        parsed = float(value)
    except ValueError as exc:
        raise argparse.ArgumentTypeError(f"must be a positive number: {value}") from exc
    if parsed <= 0:
        raise argparse.ArgumentTypeError(f"must be a positive number: {value}")
    return parsed


def usage_error(message: str) -> None:
    print(f"diff-parser3: {message}", file=sys.stderr)
    sys.exit(2)


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="diff-parser3.py",
        description="Deterministic differential harness for the Parser3 string core.",
    )
    parser.add_argument("--base", required=True, help="path to the base parser3 binary")
    parser.add_argument("--current", required=True, help="path to the current parser3 binary")
    parser.add_argument("--seed", type=int, default=767, help="corpus generation seed (default: 767)")
    parser.add_argument("--random-cases", type=parse_non_negative_int, default=8,
                        help="number of generated random inputs (default: 8)")
    parser.add_argument("--timeout", type=parse_positive_float, default=60.0,
                        help="timeout for each parser3 run in seconds (default: 60)")
    parser.add_argument("--memory-mb", type=parse_non_negative_int, default=None,
                        help="resident memory (RSS) limit per parser3 run in MiB (default: 1024; 0 disables; sanitizer default: 0)")
    parser.add_argument("--sanitizer", action="store_true",
                        help="treat ASan/UBSan diagnostics in output as failures")
    parser.add_argument("--repro-dir", default="diff-parser3-repro",
                        help="directory for saved divergence/finding reproductions (default: diff-parser3-repro)")
    parser.add_argument("--report", help="write the result report to this file")
    return parser


def sanitized_tag(tag: str) -> str:
    return re.sub(r"[^A-Za-z0-9_.-]", "_", tag)


def oracle_repro_html(finding: dict) -> str:
    tag = finding["tag"]
    lang = finding["lang"]
    prefix = [
        "@main[]",
        "$request:charset[UTF-8]",
        "$response:charset[UTF-8]",
        "$e[^file::load[binary;input.pct]]",
        "$s[^string:unescape[uri;$e.text;$.charset[UTF-8]]]",
        "$t[^taint[$s]]",
        "[$t]",
    ]
    if tag.startswith("matrix_"):
        parts = tag.split("_")
        if len(parts) == 4:
            try:
                si, di, li = int(parts[1]), int(parts[2]), int(parts[3])
                prefix[1] = f"$request:charset[{CHARSETS[si][0]}]"
                prefix[2] = f"$response:charset[{CHARSETS[di][0]}]"
                prefix[4] = f"$s[^string:unescape[uri;$e.text;$.charset[{CHARSETS[si][0]}]]]"
                prefix[6] = f"^apply-taint[{MATRIX_LANGUAGES[li]}][$t]"
            except (ValueError, IndexError):
                pass
    elif tag.startswith("client_"):
        parts = tag.split("_")
        if len(parts) == 4:
            try:
                csi, li = int(parts[1]), int(parts[3])
                prefix[2] = f"$response:charset[{CHARSETS[csi][0]}]"
                prefix[6] = f"^apply-taint[{CLIENT_LANGUAGES[li]}][$t]"
            except (ValueError, IndexError):
                pass
    elif tag.startswith("oracle_"):
        if tag.endswith("_apply"):
            prefix[6] = f"^apply-taint[{lang}][$t]"
        elif tag.endswith("_untaint"):
            prefix[6] = f"^untaint[{lang}]{{$t}}"
        else:
            prefix[6] = "[$t]"
    elif tag.startswith("unescape_"):
        prefix[6] = "[$s]"
    elif tag.startswith("path_"):
        suffix = tag.rsplit("_", 1)[-1]
        if suffix == "fullpath":
            prefix[6] = "^file:fullpath[$t]"
        elif suffix == "apply":
            prefix[6] = "^apply-taint[file-spec][$t]"
        elif suffix == "untaint":
            prefix[6] = "^untaint[file-spec]{$t}"
        else:
            prefix[6] = "[$t]"
    else:
        prefix[6] = "[$t]"
    return "\n".join(prefix) + "\n"


def save_repro(repro_root: pathlib.Path, tag: str, text: str, files: dict[str, bytes],
               repro_html: str | None = None) -> None:
    safe = sanitized_tag(tag)
    directory = repro_root / safe
    directory.mkdir(parents=True, exist_ok=True)
    (directory / "summary.txt").write_text(text, encoding="utf-8")
    for name, data in files.items():
        (directory / name).write_bytes(data)
    if "input.bin" in files:
        raw = files["input.bin"]
        (directory / "input.pct").write_text(pct(raw), encoding="ascii")
        if repro_html is None:
            repro_html = (
                "@main[]\n"
                "$request:charset[UTF-8]\n"
                "$response:charset[UTF-8]\n"
                "$e[^file::load[binary;input.pct]]\n"
                "$s[^string:unescape[uri;$e.text]]\n"
                "$t[^taint[$s]]\n"
                "[^$t]\n"
            )
        (directory / "repro.html").write_text(repro_html, encoding="utf-8")


def oracle_protocol_template(finding: dict, input_b64: str) -> str:
    lines = oracle_repro_html(finding).splitlines()
    if len(lines) < 2:
        return ""
    setup = [line.replace("input.pct", "min.pct") for line in lines[1:-1]]
    operation = lines[-1]
    return "\n".join(
        [
            HELPER_METHODS,
            "@main[]",
            "RESULT\tmeta.protocol\tB64:NzY3|",
            *setup,
            f"^oracle-op[{finding['tag']};{finding['lang']};{input_b64}]{{{operation}}}",
        ]
    ) + "\n"


def minimize_bytes(data: bytes, predicate, max_attempts: int = 12) -> tuple[bytes, dict | None]:
    best = data
    best_record = None
    attempts = 0
    chunk = max(1, len(best) // 2)
    while chunk >= 1 and attempts < max_attempts:
        reduced = False
        start = 0
        while start < len(best) and attempts < max_attempts:
            candidate = best[:start] + best[start + chunk :]
            if candidate:
                attempts += 1
                record = predicate(candidate)
                if record is not None:
                    best = candidate
                    best_record = record
                    reduced = True
                    continue
            start += chunk
        if not reduced:
            if chunk == 1:
                break
            chunk = max(1, chunk // 2)
    return best, best_record


def save_result_repro(repro_root: pathlib.Path, saved_repros: list[str],
                      input_by_id: dict[int, bytes], tag: str,
                      base_value: bytes, current_value: bytes,
                      mode: str | None = None,
                      input_data: bytes | None = None) -> None:
    text = (
        f"tag: {tag}\n"
        + (f"mode: {mode}\n" if mode else "")
        + f"base: {hex_preview(base_value)}\n"
        + f"current: {hex_preview(current_value)}\n"
    )
    files = {
        "base_value.bin": base_value,
        "current_value.bin": current_value,
    }
    if input_data is not None:
        files["input.bin"] = input_data
    else:
        match = re.match(r"(?:path_)?([0-9]{4})_", tag)
        if match:
            cid = int(match.group(1))
            if cid in input_by_id:
                files["input.bin"] = input_by_id[cid]
    name = f"diff-{mode}-{tag}" if mode else f"diff-{tag}"
    save_repro(repro_root, name, text, files)
    saved_repros.append(sanitized_tag(name))


def main(argv: list[str] | None = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)
    base_bin = pathlib.Path(args.base).resolve()
    current_bin = pathlib.Path(args.current).resolve()
    for label, path in (("base", base_bin), ("current", current_bin)):
        if not path.is_file() or not os.access(path, os.X_OK):
            usage_error(f"{label} binary is not executable: {path}")
    if args.seed < 0:
        usage_error(f"--seed must be non-negative: {args.seed}")
    memory_mb = args.memory_mb
    if memory_mb is None:
        memory_mb = 0 if args.sanitizer else 1024

    cases = build_corpus(args.seed, args.random_cases)
    temp_root = pathlib.Path(tempfile.mkdtemp(prefix="diff-parser3-"))
    repro_root = pathlib.Path(args.repro_dir).resolve()
    try:
        write_workdir(temp_root, cases)
        template = build_main_template(cases)
        paths_template = build_paths_template(cases)
        (temp_root / "diff.html").write_text(template, encoding="utf-8")
        (temp_root / "paths.html").write_text(paths_template, encoding="utf-8")

        runs = {}
        parsed_runs = {}
        for label, binary in (("base", base_bin), ("current", current_bin)):
            run = run_binary(binary, temp_root, "diff.html", args.timeout, memory_mb,
                             args.sanitizer, "default")
            if run["timed_out"]:
                raise HarnessError(f"{label}: parser run timed out after {args.timeout:g}s")
            if run["memory_exceeded"]:
                raise HarnessError(f"{label}: memory limit {memory_mb} MiB exceeded")
            parsed = parse_output(run["stdout"])
            parse_protocol(parsed[0], label)
            runs[label] = run
            parsed_runs[label] = parsed

        base_run = runs["base"]
        current_run = runs["current"]
        base_results, base_oracles, base_cookie_lines, base_cookies = parsed_runs["base"]
        cur_results, cur_oracles, cur_cookie_lines, cur_cookies = parsed_runs["current"]

        divergences: list[str] = []
        if base_run["stdout"] != current_run["stdout"]:
            divergences.append("stdout differs")
        if base_run["stderr"] != current_run["stderr"]:
            divergences.append("stderr differs")
        if base_run["returncode"] != current_run["returncode"]:
            divergences.append(f"exit code differs: {base_run['returncode']} vs {current_run['returncode']}")
        for tag in sorted(set(base_results) | set(cur_results)):
            if base_results.get(tag) != cur_results.get(tag):
                divergences.append(f"result {tag} differs")

        # Path safety modes.
        input_by_id = {case["id"]: case["data"] for case in cases}
        saved_repros: list[str] = []
        result_minwork: dict[str, pathlib.Path] = {}

        def minimize_result_input(tag: str, data: bytes, base_value: bytes,
                                  current_value: bytes,
                                  mode: str | None = None) -> tuple[bytes, bytes, bytes]:
            if mode:
                match = re.match(r"^path_([0-9]{4})_(.*)$", tag)
                new_tag = f"path_0000_{match.group(2)}" if match else tag
                template_name = "paths.html"
            else:
                match = re.match(r"^([0-9]{4})_(.*)$", tag)
                new_tag = f"0000_{match.group(2)}" if match else tag
                template_name = "main.html"
            if not match or len(data) <= 12:
                return data, base_value, current_value
            if "path" not in result_minwork:
                minwork = temp_root / "minwork"
                placeholder = [{"id": 0, "name": "min", "data": b""}]
                write_workdir(minwork, placeholder)
                (minwork / "main.html").write_text(
                    build_main_template(placeholder), encoding="utf-8"
                )
                (minwork / "paths.html").write_text(
                    build_paths_template(placeholder), encoding="utf-8"
                )
                result_minwork["path"] = minwork
            minwork = result_minwork["path"]

            def predicate(candidate: bytes) -> dict | None:
                (minwork / "inputs" / "0000.bin").write_bytes(candidate)
                (minwork / "esc" / "0000.txt").write_text(pct(candidate), encoding="ascii")
                values = {}
                for label, binary in (("base", base_bin), ("current", current_bin)):
                    run = run_binary(
                        binary, minwork, template_name, args.timeout, memory_mb,
                        False, mode or "default",
                    )
                    if run["timed_out"] or run["memory_exceeded"]:
                        return None
                    parsed = parse_output(run["stdout"])
                    if parsed[0].get("meta.protocol") != PROTOCOL_VERSION:
                        return None
                    values[label] = parsed[0].get(new_tag)
                if values.get("base") != values.get("current"):
                    return values
                return None

            best, values = minimize_bytes(data, predicate)
            if values is None:
                return data, base_value, current_value
            return best, values["base"] or b"", values["current"] or b""

        mode_results = {}
        mode_parsed = {}
        for mode in PATH_MODES:
            mode_runs = {}
            parsed_mode = {}
            for label, binary in (("base", base_bin), ("current", current_bin)):
                run = run_binary(binary, temp_root, "paths.html", args.timeout, memory_mb,
                                 args.sanitizer, mode)
                if run["timed_out"]:
                    raise HarnessError(f"{label} paths[{mode}] timed out after {args.timeout:g}s")
                if run["memory_exceeded"]:
                    raise HarnessError(f"{label} paths[{mode}]: memory limit {memory_mb} MiB exceeded")
                parsed = parse_output(run["stdout"])
                parse_protocol(parsed[0], f"{label} paths[{mode}]")
                mode_runs[label] = run
                parsed_mode[label] = parsed
            mode_results[mode] = mode_runs
            mode_parsed[mode] = parsed_mode
            if mode_runs["base"]["stdout"] != mode_runs["current"]["stdout"]:
                divergences.append(f"paths[{mode}]: stdout differs")
            if mode_runs["base"]["stderr"] != mode_runs["current"]["stderr"]:
                divergences.append(f"paths[{mode}]: stderr differs")
            if mode_runs["base"]["returncode"] != mode_runs["current"]["returncode"]:
                divergences.append(
                    f"paths[{mode}]: exit code differs: "
                    f"{mode_runs['base']['returncode']} vs {mode_runs['current']['returncode']}"
                )
            if (
                mode_runs["base"]["stdout"] != mode_runs["current"]["stdout"]
                or mode_runs["base"]["stderr"] != mode_runs["current"]["stderr"]
                or mode_runs["base"]["returncode"] != mode_runs["current"]["returncode"]
            ):
                text = (
                    f"mode: {mode}\n"
                    f"base_exit: {mode_runs['base']['returncode']}\n"
                    f"current_exit: {mode_runs['current']['returncode']}\n"
                )
                save_repro(
                    repro_root,
                    f"diff-paths-{mode}-raw",
                    text,
                    {
                        "base.stdout": mode_runs["base"]["stdout"],
                        "current.stdout": mode_runs["current"]["stdout"],
                        "base.stderr": mode_runs["base"]["stderr"],
                        "current.stderr": mode_runs["current"]["stderr"],
                    },
                )
                saved_repros.append(f"diff-paths-{mode}-raw")
            br = parsed_mode["base"][0]
            cr = parsed_mode["current"][0]
            for tag in sorted(set(br) | set(cr)):
                if br.get(tag) != cr.get(tag):
                    divergences.append(f"paths[{mode}]: result {tag} differs")
                    base_val = br.get(tag, b"")
                    cur_val = cr.get(tag, b"")
                    input_data = None
                    match = re.match(r"^path_([0-9]{4})_", tag)
                    if match:
                        cid = int(match.group(1))
                        if cid in input_by_id:
                            input_data, base_val, cur_val = minimize_result_input(
                                tag, input_by_id[cid], base_val, cur_val, mode
                            )
                    save_result_repro(repro_root, saved_repros, input_by_id, tag,
                                      base_val, cur_val, mode, input_data=input_data)

        # Oracle findings.
        # Validate current and base separately for pre-existing classification.
        def collect_findings(records: list[dict], prefix: str, path_mode: str | None) -> list[dict]:
            out = []
            for record in records:
                reason = validate_oracle_record(record, path_mode)
                if reason:
                    out.append({
                        "prefix": prefix,
                        "mode": path_mode,
                        "tag": record["tag"],
                        "lang": record["lang"],
                        "input": record["input"],
                        "reason": reason,
                        "status": record["status"],
                        "value": record["value"],
                    })
            return out

        base_findings = collect_findings(base_oracles, "base", None)
        cur_findings = collect_findings(cur_oracles, "current", None)
        for finding in validate_cookie_headers(cur_cookies, cur_cookie_lines):
            cur_findings.append({
                "prefix": "current", "mode": None, "tag": "Set-Cookie",
                "lang": "http-cookie", "input": b"", "reason": finding,
                "status": "OK", "value": b"",
            })
        for finding in validate_cookie_headers(base_cookies, base_cookie_lines):
            base_findings.append({
                "prefix": "base", "mode": None, "tag": "Set-Cookie",
                "lang": "http-cookie", "input": b"", "reason": finding,
                "status": "OK", "value": b"",
            })
        for finding in validate_error_probes(base_results):
            base_findings.append({
                "prefix": "base", "mode": None, "tag": "error-probe",
                "lang": "error", "input": b"", "reason": finding,
                "status": "ERR", "value": b"",
            })
        for finding in validate_error_probes(cur_results):
            cur_findings.append({
                "prefix": "current", "mode": None, "tag": "error-probe",
                "lang": "error", "input": b"", "reason": finding,
                "status": "ERR", "value": b"",
            })
        for mode in PATH_MODES:
            base_findings.extend(collect_findings(mode_parsed[mode]["base"][1], "base", mode))
            cur_findings.extend(collect_findings(mode_parsed[mode]["current"][1], "current", mode))

        base_keys = {(f["tag"], f["reason"], f["mode"]) for f in base_findings}
        new_findings = [f for f in cur_findings if (f["tag"], f["reason"], f["mode"]) not in base_keys]
        pre_existing = len(cur_findings) - len(new_findings)

        # Sanitizer diagnostics.
        sanitizer_failed = False
        sanitizer_patterns = (b"AddressSanitizer", b"LeakSanitizer", b"UndefinedBehaviorSanitizer", b"runtime error:")
        if args.sanitizer:
            for label, run in (("base", base_run), ("current", current_run)):
                data = run["stdout"] + b"\n" + run["stderr"]
                if any(pattern in data for pattern in sanitizer_patterns):
                    sanitizer_failed = True
                    divergences.append(f"{label}: sanitizer diagnostic detected")
            for mode in PATH_MODES:
                for label, run in mode_results[mode].items():
                    data = run["stdout"] + b"\n" + run["stderr"]
                    if any(pattern in data for pattern in sanitizer_patterns):
                        sanitizer_failed = True
                        divergences.append(f"paths[{mode}] {label}: sanitizer diagnostic detected")

        def minimize_oracle_finding(finding: dict) -> dict:
            data = finding.get("input", b"")
            if len(data) <= 12 or not finding["tag"].startswith(
                ("oracle_", "client_", "matrix_", "path_", "unescape_")
            ):
                return finding

            def predicate(candidate: bytes) -> dict | None:
                (temp_root / "min.pct").write_text(pct(candidate), encoding="ascii")
                template = oracle_protocol_template(
                    finding, base64.b64encode(candidate).decode("ascii")
                )
                (temp_root / "min.html").write_text(template, encoding="utf-8")
                run = run_binary(
                    current_bin, temp_root, "min.html", args.timeout, memory_mb,
                    False, finding["mode"] or "default",
                )
                if run["timed_out"] or run["memory_exceeded"]:
                    return None
                parsed = parse_output(run["stdout"])
                for record in parsed[1]:
                    if record["tag"] == finding["tag"]:
                        if validate_oracle_record(record, finding["mode"]) == finding["reason"]:
                            return record
                return None

            best, record = minimize_bytes(data, predicate)
            if record is None:
                return finding
            minimized = dict(finding)
            minimized["input"] = best
            minimized["value"] = record["value"]
            return minimized

        # Save reproductions.
        if divergences or new_findings or cur_findings:
            for tag in sorted(set(base_results) | set(cur_results)):
                if base_results.get(tag) != cur_results.get(tag):
                    base_val = base_results.get(tag, b"")
                    cur_val = cur_results.get(tag, b"")
                    input_data = None
                    match = re.match(r"^([0-9]{4})_", tag)
                    if match:
                        cid = int(match.group(1))
                        if cid in input_by_id:
                            input_data, base_val, cur_val = minimize_result_input(
                                tag, input_by_id[cid], base_val, cur_val
                            )
                    save_result_repro(repro_root, saved_repros, input_by_id, tag,
                                      base_val, cur_val, input_data=input_data)
            # Save oracle findings (both base and current, limited to keep directory usable).
            for finding in (cur_findings[:80]):
                finding = minimize_oracle_finding(finding)
                key = f"oracle-{finding['mode'] or 'main'}-{finding['tag']}"
                text = (
                    f"tag: {finding['tag']}\n"
                    f"mode: {finding['mode'] or 'main'}\n"
                    f"lang: {finding['lang']}\n"
                    f"reason: {finding['reason']}\n"
                    f"input: {hex_preview(finding['input'])}\n"
                    f"output: {hex_preview(finding['value'])}\n"
                )
                files = {"input.bin": finding["input"], "output.bin": finding["value"]}
                if finding["mode"]:
                    files["auto.p"] = (
                        f"@conf[filespec]\n$TAINTED-FILE-PATH-SAFETY[{finding['mode']}]\n"
                    ).encode("ascii")
                save_repro(repro_root, key, text, files, oracle_repro_html(finding))
                saved_repros.append(sanitized_tag(key))
            if divergences and not any("result " in d for d in divergences):
                text = "differential:\n" + "\n".join(divergences) + "\n"
                save_repro(
                    repro_root,
                    "diff-raw",
                    text,
                    {
                        "base.stdout": base_run["stdout"],
                        "current.stdout": current_run["stdout"],
                        "base.stderr": base_run["stderr"],
                        "current.stderr": current_run["stderr"],
                    },
                )
                saved_repros.append("diff-raw")

        total_oracles = len(cur_oracles) + sum(
            len(mode_parsed[mode]["current"][1]) for mode in PATH_MODES
        )
        report_lines = [
            "diff-parser3: differential harness",
            f"seed: {args.seed}",
            f"corpus: {len(cases)} inputs ({len(FIXED_TEXT_CASES)} fixed, {args.random_cases} random)",
            f"base: {base_bin}",
            f"current: {current_bin}",
            f"timeout_s: {args.timeout:g}",
            f"memory_mb: {memory_mb}",
            f"sanitizer: {'on' if args.sanitizer else 'off'}",
            f"differential: {'OK' if not divergences else 'FAIL'} (results={len(cur_results)}, divergences={len(divergences)})",
            f"security-oracle: {'OK' if not cur_findings else 'FINDINGS'} "
            f"(cases={total_oracles}, findings={len(cur_findings)}, pre-existing={pre_existing}, new={len(new_findings)})",
            f"sanitizer-check: {'OK' if not sanitizer_failed else 'FAIL'}",
            f"path-modes: {' '.join(PATH_MODES)}",
        ]
        if divergences:
            report_lines.append("divergences:")
            report_lines.extend(f"  - {item}" for item in divergences[:40])
        if cur_findings:
            groups = collections.Counter(
                (finding["mode"] or "main", finding["lang"], finding["reason"])
                for finding in cur_findings
            )
            report_lines.append("oracle findings by group:")
            for (mode, lang, reason), count in groups.most_common():
                report_lines.append(f"  - {mode}/{lang}: {reason} ({count})")
            report_lines.append("oracle findings (first 20):")
            for finding in cur_findings[:20]:
                prefix = f"{finding['mode']}/" if finding["mode"] else ""
                report_lines.append(
                    f"  - {prefix}{finding['tag']} [{finding['lang']}]: {finding['reason']}"
                )
            if len(cur_findings) > 20:
                report_lines.append(f"  ... {len(cur_findings) - 20} more")
        if new_findings:
            report_lines.append("new oracle findings:")
            for finding in new_findings[:20]:
                prefix = f"{finding['mode']}/" if finding["mode"] else ""
                report_lines.append(
                    f"  - {prefix}{finding['tag']} [{finding['lang']}]: {finding['reason']}"
                )
        if saved_repros:
            report_lines.append(f"repro_dir: {repro_root}")
        report = "\n".join(report_lines) + "\n"
        sys.stdout.write(report)
        if args.report:
            pathlib.Path(args.report).write_text(report, encoding="utf-8")
        if divergences or cur_findings or sanitizer_failed:
            return 1
        return 0
    except HarnessError as exc:
        print(f"diff-parser3: {exc}", file=sys.stderr)
        return 1
    finally:
        shutil.rmtree(temp_root, ignore_errors=True)


if __name__ == "__main__":
    sys.exit(main())
