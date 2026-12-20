#!/bin/sh
# Adapt a disposable Parser3 build copy for MinGW-w64 under MSYS2.
#
# Called by tools/windows/build.sh after copying parser3/ into
# build/windows/parser3 and before branding/configure. The tracked parser3/
# tree is never edited. Every edit asserts the expected match count, so an
# upstream change that touches one of these places fails the build loudly and
# forces an update of this script (ADR 0019).
#
# Usage: adapt-mingw.sh <parser3-tree>
set -eu

[ $# -eq 1 ] || { echo "usage: adapt-mingw.sh <parser3-tree>" >&2; exit 2; }
TREE=$1
[ -f "$TREE/configure" ] || { echo "adapt-mingw: $TREE is not a Parser3 tree" >&2; exit 2; }

die() {
	echo "adapt-mingw: $*" >&2
	exit 1
}

commit_edit() {
	cat "$2" > "$1"
	rm -f "$2"
}

# Replace literal occurrences on every line, requiring the exact total count.
replace_exact() {
	file="$TREE/$1"
	old=$2
	new=$3
	expected=$4
	[ -f "$file" ] || die "missing $1"
	awk -v old="$old" -v new="$new" -v expected="$expected" '
		{
			line=$0
			out=""
			count=0
			while ((pos=index(line, old)) > 0) {
				out = out substr(line, 1, pos - 1) new
				line = substr(line, pos + length(old))
				count++
			}
			total += count
			print out line
		}
		END { if (total != expected) exit 1 }
	' "$file" > "$file.adapt.tmp" || {
		rm -f "$file.adapt.tmp"
		die "$1: expected $expected occurrences of \"$old\""
	}
	commit_edit "$file" "$file.adapt.tmp"
}

# Delete lines equal to the given text, requiring the exact count.
delete_line() {
	file="$TREE/$1"
	target=$2
	expected=$3
	[ -f "$file" ] || die "missing $1"
	awk -v target="$target" -v expected="$expected" '
		$0 == target { count++; next }
		{ print }
		END { if (count != expected) exit 1 }
	' "$file" > "$file.adapt.tmp" || {
		rm -f "$file.adapt.tmp"
		die "$1: expected $expected lines \"$target\""
	}
	commit_edit "$file" "$file.adapt.tmp"
}

# Insert a line after the first line equal to the anchor.
insert_after_line() {
	file="$TREE/$1"
	anchor=$2
	new=$3
	expected=$4
	[ -f "$file" ] || die "missing $1"
	awk -v anchor="$anchor" -v new="$new" -v expected="$expected" '
		{ print }
		$0 == anchor { print new; count++ }
		END { if (count != expected) exit 1 }
	' "$file" > "$file.adapt.tmp" || {
		rm -f "$file.adapt.tmp"
		die "$1: expected $expected lines \"$anchor\""
	}
	commit_edit "$file" "$file.adapt.tmp"
}

replace_all_msc_token() {
	# file, expected count of _MSC_VER occurrences
	replace_exact "$1" _MSC_VER _WIN32 "$2"
}

# Mechanical Windows branch selection: MinGW defines _WIN32, MSVC defines both
# _WIN32 and _MSC_VER, so the existing MSVC paths stay unchanged.
replace_all_msc_token src/classes/file.C 1
replace_all_msc_token src/classes/inet.C 1
replace_all_msc_token src/include/pa_common.h 1
replace_all_msc_token src/include/pa_dir.h 3
replace_all_msc_token src/include/pa_file.h 1
replace_all_msc_token src/include/pa_http.h 1
replace_all_msc_token src/include/pa_os.h 1
replace_all_msc_token src/include/pa_socks.h 1
replace_all_msc_token src/include/pa_threads.h 2
replace_all_msc_token src/lib/smtp/comms.C 2
replace_all_msc_token src/lib/smtp/smtp.C 1
replace_all_msc_token src/lib/smtp/smtp.h 3
replace_all_msc_token src/main/pa_dir.C 1
replace_all_msc_token src/main/pa_exec.C 4
replace_all_msc_token src/main/pa_file.C 4
replace_all_msc_token src/main/pa_http.C 1
replace_all_msc_token src/main/pa_os.C 3
replace_all_msc_token src/main/pa_random.C 3
replace_all_msc_token src/main/pa_socks.C 1
replace_all_msc_token src/main/pa_threads.C 1
replace_all_msc_token src/targets/cgi/pa_sapi_info.h 1
replace_all_msc_token src/types/pa_vstatus.C 5

# Winsock2 must be included before windows.h on MinGW as well, but MSVC-only
# warning pragmas must stay under _MSC_VER.
awk '
	{ lines[NR] = $0 }
	END {
		for (i = 1; i <= NR; i++)
			if (lines[i] == "#ifdef _MSC_VER" && lines[i+1] == "" &&
				index(lines[i+2], "// must be the very first Windows include") == 1)
				lines[i] = "#ifdef _WIN32"
		for (i = 1; i <= NR; i++) {
			print lines[i]
			if (lines[i] == "#include <winsock2.h>") {
				print ""
				print "#endif"
				print ""
				print "#ifdef _MSC_VER"
				count++
			}
		}
		if (count != 1) exit 1
	}
' "$TREE/src/include/pa_config_includes.h" > "$TREE/src/include/pa_config_includes.h.adapt.tmp" || {
	rm -f "$TREE/src/include/pa_config_includes.h.adapt.tmp"
	die "src/include/pa_config_includes.h: expected one winsock2.h Windows include block"
}
commit_edit "$TREE/src/include/pa_config_includes.h" "$TREE/src/include/pa_config_includes.h.adapt.tmp"

# MinGW (unlike MSVC) needs an explicit underlying type so that the union with
# CORD-sized bitfields keeps sizeof(Languages) == sizeof(CORD).
replace_exact src/include/pa_string.h \
	'#if _MSC_VER >= 1900' \
	'#if _MSC_VER >= 1900 || defined(_WIN32)' 1
replace_exact src/include/pa_string.h \
	'/// required for VS2015+ to make sizeof(Languages::opt) == sizeof(CORD), will be 16 byte under x64 without it' \
	'/// required for VS2015+ and Windows/MinGW to make sizeof(Languages::opt) == sizeof(CORD), will be 16 byte under x64 without it' 1

# MSVC integer extensions in the Windows rusage/gettimeofday code.
replace_exact src/types/pa_vstatus.C 'unsigned __int64' 'unsigned long long' 3
replace_exact src/types/pa_vstatus.C '116444736000000000i64' '116444736000000000ULL' 1
replace_exact src/types/pa_vstatus.C '10000000i64' '10000000LL' 2
replace_exact src/types/pa_vstatus.C '10i64' '10LL' 1

# MinGW has wincrypt.h but does not pull it in from windows.h.
insert_after_line src/main/pa_random.C '#include <windows.h>' '#include <wincrypt.h>' 1

# Keep MSVC-only crtdbg.h / __try-based exception suppression under _MSC_VER,
# while the rest of the CGI entry point uses the Windows branch on MinGW.
replace_exact src/targets/cgi/parser3.C '#ifdef _MSC_VER' '#ifdef _WIN32' 4
replace_exact src/targets/cgi/parser3.C '#ifndef _MSC_VER' '#ifndef _WIN32' 5
delete_line src/targets/cgi/parser3.C '#include <crtdbg.h>' 1
insert_after_line src/targets/cgi/parser3.C '#include <direct.h>' '#endif' 1
insert_after_line src/targets/cgi/parser3.C '#include <direct.h>' '#include <crtdbg.h>' 1
insert_after_line src/targets/cgi/parser3.C '#include <direct.h>' '#ifdef _MSC_VER' 1

# configure: dll extension and the Windows socket/crypto libraries.
replace_exact configure.ac \
	'  *cygwin* ) dll_extension=dll;;' \
	'  *cygwin* | *mingw* ) dll_extension=dll;;' 1
awk '
	{ print }
	/AC_DEFINE\(WIN32,,Windows32 target platform\)/ { hit = 1 }
	hit && /^[[:space:]]*;;$/ {
		print "  *-mingw*)"
		print "\t  LIBS=\"$LIBS -lws2_32 -ladvapi32\""
		print "  ;;"
		hit = 0
		inserted++
	}
	END { if (inserted != 1) exit 1 }
' "$TREE/configure.ac" > "$TREE/configure.ac.adapt.tmp" || {
	rm -f "$TREE/configure.ac.adapt.tmp"
	die "configure.ac: expected one WIN32 host case"
}
commit_edit "$TREE/configure.ac" "$TREE/configure.ac.adapt.tmp"

replace_exact configure \
	'  *cygwin* ) dll_extension=dll;;' \
	'  *cygwin* | *mingw* ) dll_extension=dll;;' 1
awk '
	{ print }
	/^printf "%s\\n" "#define WIN32 \/\*\*\/" >>confdefs\.h$/ { hit = 1 }
	hit && /^  ;;$/ {
		print "  *-mingw*)"
		print ""
		print "LIBS=\"$LIBS -lws2_32 -ladvapi32\""
		print ""
		print "  ;;"
		hit = 0
		inserted++
	}
	END { if (inserted != 1) exit 1 }
' "$TREE/configure" > "$TREE/configure.adapt.tmp" || {
	rm -f "$TREE/configure.adapt.tmp"
	die "configure: expected one WIN32 host case"
}
commit_edit "$TREE/configure" "$TREE/configure.adapt.tmp"
