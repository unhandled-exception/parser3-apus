@echo off
rem OpenSSL is vendored: tools\windows\build-openssl.cmd builds lib\openssl
rem from lib_src/ (headers, import library and DLL).
setlocal EnableExtensions
if not exist build mkdir build
if not "%~1"=="" (
	echo build-msvc: unexpected argument "%~1"; no options are accepted 1>&2
	exit /b 1
)

set "INCLUDES=/Iparser3\src\lib\pa_apus_crypto /Iparser3\src\include /Iparser3\src\lib\md5 /Iparser3\src\classes /Iunit"
set "OPENSSL_DIR=%CD%\lib\openssl"
call "%CD%\tools\windows\build-openssl.cmd"
if errorlevel 1 exit /b 1
if not exist "%OPENSSL_DIR%\include\openssl\evp.h" (
	echo build-msvc: OpenSSL headers not found in "%OPENSSL_DIR%\include" 1>&2
	exit /b 1
)
set "OPENSSL_LIB="
if exist "%OPENSSL_DIR%\lib\libcrypto.lib" set "OPENSSL_LIB=%OPENSSL_DIR%\lib\libcrypto.lib"
if not defined OPENSSL_LIB if exist "%OPENSSL_DIR%\lib\crypto.lib" set "OPENSSL_LIB=%OPENSSL_DIR%\lib\crypto.lib"
if not defined OPENSSL_LIB (
	echo build-msvc: OpenSSL import library not found in "%OPENSSL_DIR%\lib"; expected libcrypto.lib or crypto.lib 1>&2
	exit /b 1
)

> build\openssl_version_probe.c echo #include "openssl/opensslv.h"
>> build\openssl_version_probe.c echo #if OPENSSL_VERSION_NUMBER ^< 0x30000000L
>> build\openssl_version_probe.c echo #error OpenSSL 3.0 or newer is required
>> build\openssl_version_probe.c echo #endif
>> build\openssl_version_probe.c echo APUS_OPENSSL_MAJOR=OPENSSL_VERSION_MAJOR
rem Keep the >= 3.0 gate in sync with Makefile and tools/lint-apus.sh.
cl /nologo /EP /I"%OPENSSL_DIR%\include" build\openssl_version_probe.c > build\openssl_version_probe.txt
if not errorlevel 1 goto version_probe_ok
del /q build\openssl_version_probe.c build\openssl_version_probe.txt
echo build-msvc: OpenSSL 3.0 or newer headers are required in "%OPENSSL_DIR%\include" 1>&2
exit /b 1
:version_probe_ok
set "OPENSSL_MAJOR="
for /f "tokens=2 delims==" %%V in ('findstr /B "APUS_OPENSSL_MAJOR=" build\openssl_version_probe.txt') do set "OPENSSL_MAJOR=%%V"
del /q build\openssl_version_probe.c build\openssl_version_probe.txt
if not defined OPENSSL_MAJOR (
	echo build-msvc: cannot determine OpenSSL major version from headers 1>&2
	exit /b 1
)
if %OPENSSL_MAJOR% LSS 3 (
	echo build-msvc: OpenSSL 3.0 or newer is required; headers report major %OPENSSL_MAJOR% 1>&2
	exit /b 1
)

set "OPENSSL_DLL=libcrypto-%OPENSSL_MAJOR%-x64.dll"
set "OPENSSL_DLL_FOUND=0"
if exist "%OPENSSL_DIR%\bin\%OPENSSL_DLL%" (
	copy /Y "%OPENSSL_DIR%\bin\%OPENSSL_DLL%" build\ >nul
	if errorlevel 1 (
		echo build-msvc: failed to copy %OPENSSL_DLL% into build 1>&2
		exit /b 1
	)
	set "OPENSSL_DLL_FOUND=1"
)
if "%OPENSSL_DLL_FOUND%"=="0" (
	where /q "%OPENSSL_DLL%"
	if errorlevel 1 (
		echo build-msvc: %OPENSSL_DLL% not found in "%OPENSSL_DIR%\bin" or PATH 1>&2
		exit /b 1
	)
)

set "OPENSSL_VERSION="
for /f "tokens=1" %%V in ('type "%OPENSSL_DIR%\.apus-version" 2^>nul') do if not defined OPENSSL_VERSION set "OPENSSL_VERSION=%%V"
if not defined OPENSSL_VERSION (
	echo build-msvc: cannot read OpenSSL version from "%OPENSSL_DIR%\.apus-version" 1>&2
	exit /b 1
)
set "GOST_ENGINE_ARCHIVE="
for %%F in ("lib_src\gost-engine-*.tar.gz") do (
	if defined GOST_ENGINE_ARCHIVE (
		echo build-msvc: expected exactly one lib_src\gost-engine-*.tar.gz 1>&2
		exit /b 1
	)
	set "GOST_ENGINE_ARCHIVE=%%~nxF"
)
if not defined GOST_ENGINE_ARCHIVE (
	echo build-msvc: lib_src\gost-engine-*.tar.gz not found 1>&2
	exit /b 1
)
set "GOST_ENGINE_VERSION=%GOST_ENGINE_ARCHIVE:gost-engine-=%"
set "GOST_ENGINE_VERSION=%GOST_ENGINE_VERSION:.tar.gz=%"
if "%GOST_ENGINE_VERSION:~0,1%"=="v" set "GOST_ENGINE_VERSION=%GOST_ENGINE_VERSION:~1%"

set "CRYPTO_OBJ=build\pa_apus_crypto.obj build\pa_apus_crypto_openssl.obj"
set "OPENSSL_CL_FLAGS=/std:c++17 /I"%OPENSSL_DIR%\include" /DAPUS_OPENSSL_VERSION=%OPENSSL_VERSION% /DAPUS_GOST_ENGINE_VERSION=%GOST_ENGINE_VERSION%"
rem /WX включает -Werror для ядра crypto и C++-тестов.
set "STRICT_CL_FLAGS=%OPENSSL_CL_FLAGS% /WX"
set "OPENSSL_LINK="%OPENSSL_LIB%""

cl /nologo /c /TP /EHsc /O2 /W3 %INCLUDES% %STRICT_CL_FLAGS% /Fo:build\pa_apus_crypto.obj parser3\src\lib\pa_apus_crypto\pa_apus_crypto.C
if errorlevel 1 exit /b 1
cl /nologo /c /TP /EHsc /O2 /W3 %INCLUDES% %STRICT_CL_FLAGS% /Fo:build\pa_apus_crypto_openssl.obj parser3\src\lib\pa_apus_crypto\pa_apus_crypto_openssl.C
if errorlevel 1 exit /b 1

cl /nologo /c /TP /EHsc /O2 /W3 %INCLUDES% %STRICT_CL_FLAGS% /Fo:build\test_apus_crypto.obj unit\test_apus_crypto.C
if errorlevel 1 exit /b 1
link /nologo /OUT:build\test_apus_crypto.exe %CRYPTO_OBJ% build\test_apus_crypto.obj %OPENSSL_LINK%
if errorlevel 1 exit /b 1
call :check_openssl_binary build\test_apus_crypto.exe
if errorlevel 1 exit /b 1
build\test_apus_crypto.exe
if errorlevel 1 exit /b 1

cl /nologo /c /TP /EHsc /O2 /W3 %INCLUDES% %STRICT_CL_FLAGS% /Fo:build\test_vectors.obj unit\test_vectors.C
if errorlevel 1 exit /b 1
link /nologo /OUT:build\test_vectors.exe %CRYPTO_OBJ% build\test_vectors.obj %OPENSSL_LINK%
if errorlevel 1 exit /b 1
call :check_openssl_binary build\test_vectors.exe
if errorlevel 1 exit /b 1
build\test_vectors.exe
if errorlevel 1 exit /b 1

cl /nologo /c /TP /EHsc /O2 /W3 %INCLUDES% %STRICT_CL_FLAGS% /Fo:build\test_legacy.obj unit\test_legacy.C
if errorlevel 1 exit /b 1
link /nologo /OUT:build\test_legacy.exe %CRYPTO_OBJ% build\test_legacy.obj %OPENSSL_LINK%
if errorlevel 1 exit /b 1
call :check_openssl_binary build\test_legacy.exe
if errorlevel 1 exit /b 1
build\test_legacy.exe
if errorlevel 1 exit /b 1

cl /nologo /c /TP /EHsc /O2 /W3 %INCLUDES% %STRICT_CL_FLAGS% /Fo:build\test_framework.obj unit\test_framework.C
if errorlevel 1 exit /b 1
link /nologo /OUT:build\test_framework.exe build\test_framework.obj
if errorlevel 1 exit /b 1
build\test_framework.exe
if errorlevel 1 exit /b 1

cl /nologo /c /TP /EHsc /O2 /W3 %INCLUDES% %STRICT_CL_FLAGS% /Fo:build\test_apus_crypto_policy.obj unit\test_apus_crypto_policy.C
if errorlevel 1 exit /b 1
link /nologo /OUT:build\test_apus_crypto_policy.exe build\test_apus_crypto_policy.obj
if errorlevel 1 exit /b 1
build\test_apus_crypto_policy.exe
if errorlevel 1 exit /b 1

cl /nologo /c /TP /EHsc /O2 /W3 %INCLUDES% %STRICT_CL_FLAGS% /Fo:build\test_argon2.obj unit\test_argon2.C
if errorlevel 1 exit /b 1
link /nologo /OUT:build\test_argon2.exe %CRYPTO_OBJ% build\test_argon2.obj %OPENSSL_LINK%
if errorlevel 1 exit /b 1
call :check_openssl_binary build\test_argon2.exe
if errorlevel 1 exit /b 1
build\test_argon2.exe
if errorlevel 1 exit /b 1

cl /nologo /c /TP /EHsc /O2 /W3 %INCLUDES% %STRICT_CL_FLAGS% /Fo:build\test_wipe.obj unit\test_wipe.C
if errorlevel 1 exit /b 1
link /nologo /OUT:build\test_wipe.exe %CRYPTO_OBJ% build\test_wipe.obj %OPENSSL_LINK%
if errorlevel 1 exit /b 1
call :check_openssl_binary build\test_wipe.exe
if errorlevel 1 exit /b 1
build\test_wipe.exe
if errorlevel 1 exit /b 1

rem unit\test_digest_wipe.C намеренно не собирается в Windows:
rem перехват EVP_DigestFinal_ex из DLL OpenSSL ненадёжен.
rem unit/Makefile собирает и запускает тест на macOS и Linux.

cl /nologo /c /TP /EHsc /O2 /W3 %INCLUDES% %STRICT_CL_FLAGS% /Fo:build\test_gost.obj unit\test_gost.C
if errorlevel 1 exit /b 1
link /nologo /OUT:build\test_gost.exe %CRYPTO_OBJ% build\test_gost.obj %OPENSSL_LINK%
if errorlevel 1 exit /b 1
call :check_openssl_binary build\test_gost.exe
if errorlevel 1 exit /b 1
build\test_gost.exe
if "%errorlevel%"=="77" goto test_gost_skip
if errorlevel 1 exit /b 1
goto test_gost_done
:test_gost_skip
echo SKIP: test_gost (gostprov not built)
:test_gost_done

cl /nologo /c /TP /EHsc /O2 /W3 %INCLUDES% %STRICT_CL_FLAGS% /Fo:build\test_version.obj unit\test_version.C
if errorlevel 1 exit /b 1
link /nologo /OUT:build\test_version.exe build\test_version.obj
if errorlevel 1 exit /b 1
build\test_version.exe
if errorlevel 1 exit /b 1

cl /nologo /c /TP /EHsc /O2 /W3 %INCLUDES% %STRICT_CL_FLAGS% /Fo:build\test_version_lto.obj unit\test_version_lto.C
if errorlevel 1 exit /b 1
link /nologo /OUT:build\test_version_lto.exe build\test_version_lto.obj
if errorlevel 1 exit /b 1
build\test_version_lto.exe
if errorlevel 1 exit /b 1

cl /nologo /c /TP /EHsc /O2 /W3 %INCLUDES% %OPENSSL_CL_FLAGS% /Fo:build\pa_os.obj parser3\src\main\pa_os.C
if errorlevel 1 exit /b 1
cl /nologo /c /TP /EHsc /O2 /W3 %INCLUDES% %STRICT_CL_FLAGS% /Fo:build\test_timer.obj unit\test_timer.C
if errorlevel 1 exit /b 1
link /nologo /OUT:build\test_timer.exe build\test_timer.obj build\pa_os.obj
if errorlevel 1 exit /b 1
build\test_timer.exe
if "%errorlevel%"=="77" goto test_timer_skip
if errorlevel 1 exit /b 1
goto test_timer_done
:test_timer_skip
echo SKIP: test_timer (not macOS)
:test_timer_done

cl /nologo /c /TC /O2 /W3 %INCLUDES% /Fo:build\pa_sha2.obj parser3\src\lib\md5\pa_sha2.c
if errorlevel 1 exit /b 1
cl /nologo /c /TC /O2 /W3 /DSHA2_UNROLL_TRANSFORM %INCLUDES% /Fo:build\pa_sha2_uni.obj parser3\src\lib\md5\pa_sha2.c
if errorlevel 1 exit /b 1
cl /nologo /c /TC /O2 /W3 %INCLUDES% /Fo:build\test_sha2.obj unit\test_sha2.c
if errorlevel 1 exit /b 1
link /nologo /OUT:build\test_sha2.exe build\pa_sha2.obj build\test_sha2.obj
if errorlevel 1 exit /b 1
build\test_sha2.exe
if errorlevel 1 exit /b 1
link /nologo /OUT:build\test_sha2_unrolled.exe build\pa_sha2_uni.obj build\test_sha2.obj
if errorlevel 1 exit /b 1
build\test_sha2_unrolled.exe
if errorlevel 1 exit /b 1
rem Автономный стенд строкового ядра: настоящие исходники Parser3 (String,
rem charset, CORD, untaint) с PA_DEBUG_DISABLE_GC, unit-конфигом и стабом pcre2.
set "STRING_INCLUDES=%INCLUDES% /Iparser3\src\main /Iparser3\src\types /Iparser3\src\sql /Iparser3\src\lib\punycode /Iparser3\src\lib\cord\include /Iunit\config"
set "STRING_CORE_DEFINES=/DHAVE_CONFIG_H /DWIN32 /DNOMINMAX /D_CRT_SECURE_NO_WARNINGS /DPA_DEBUG_DISABLE_GC /DPCRE2_STATIC"
set "STRING_CORE_CXX_FLAGS=/nologo /c /TP /EHsc /std:c++17 /O2 /W3 /Gy /utf-8 %STRING_INCLUDES% %STRING_CORE_DEFINES%"
set "STRING_CORE_C_FLAGS=/nologo /c /TC /O2 /W3 /Gy /utf-8 %STRING_INCLUDES% %STRING_CORE_DEFINES%"
set "STRING_CORE_OBJ=build\pa_string.obj build\pa_charset.obj build\pa_charsets.obj build\untaint.obj build\pa_exception.obj build\pa_common.obj build\pa_int.obj build\pa_base64.obj build\pa_threads.obj build\pa_dictionary.obj build\cordbscs.obj build\cordxtra.obj build\pa_pcre_chartables.obj build\pa_pcre_valid_utf8.obj build\pa_convert_utf.obj"

cl %STRING_CORE_CXX_FLAGS% /Fo:build\pa_string.obj parser3\src\main\pa_string.C
if errorlevel 1 exit /b 1
cl %STRING_CORE_CXX_FLAGS% /Fo:build\pa_charset.obj parser3\src\main\pa_charset.C
if errorlevel 1 exit /b 1
cl %STRING_CORE_CXX_FLAGS% /Fo:build\pa_charsets.obj parser3\src\main\pa_charsets.C
if errorlevel 1 exit /b 1
cl %STRING_CORE_CXX_FLAGS% /Fo:build\untaint.obj parser3\src\main\untaint.C
if errorlevel 1 exit /b 1
cl %STRING_CORE_CXX_FLAGS% /Fo:build\pa_exception.obj parser3\src\main\pa_exception.C
if errorlevel 1 exit /b 1
cl %STRING_CORE_CXX_FLAGS% /Fo:build\pa_common.obj parser3\src\main\pa_common.C
if errorlevel 1 exit /b 1
cl %STRING_CORE_CXX_FLAGS% /Fo:build\pa_int.obj parser3\src\main\pa_int.C
if errorlevel 1 exit /b 1
cl %STRING_CORE_CXX_FLAGS% /Fo:build\pa_base64.obj parser3\src\main\pa_base64.C
if errorlevel 1 exit /b 1
cl %STRING_CORE_CXX_FLAGS% /Fo:build\pa_threads.obj parser3\src\main\pa_threads.C
if errorlevel 1 exit /b 1
cl %STRING_CORE_CXX_FLAGS% /Fo:build\pa_dictionary.obj parser3\src\main\pa_dictionary.C
if errorlevel 1 exit /b 1
cl %STRING_CORE_C_FLAGS% /Fo:build\cordbscs.obj parser3\src\lib\cord\cordbscs.c
if errorlevel 1 exit /b 1
cl %STRING_CORE_C_FLAGS% /Fo:build\cordxtra.obj parser3\src\lib\cord\cordxtra.c
if errorlevel 1 exit /b 1
cl %STRING_CORE_C_FLAGS% /Fo:build\pa_pcre_chartables.obj parser3\src\lib\pcre\pa_pcre_chartables.c
if errorlevel 1 exit /b 1
cl %STRING_CORE_C_FLAGS% /Fo:build\pa_pcre_valid_utf8.obj parser3\src\lib\pcre\pa_pcre_valid_utf8.c
if errorlevel 1 exit /b 1
cl %STRING_CORE_C_FLAGS% /Fo:build\pa_convert_utf.obj parser3\src\lib\punycode\pa_convert_utf.c
if errorlevel 1 exit /b 1
cl %STRING_CORE_CXX_FLAGS% /WX /Fo:build\test_apus_string_core.obj unit\test_apus_string_core.C
if errorlevel 1 exit /b 1
cl %STRING_CORE_CXX_FLAGS% /WX /Fo:build\string_core_support.obj unit\string_core_support.C
if errorlevel 1 exit /b 1
link /nologo /OUT:build\test_apus_string_core.exe /OPT:REF build\test_apus_string_core.obj build\string_core_support.obj %STRING_CORE_OBJ%
if errorlevel 1 exit /b 1
build\test_apus_string_core.exe
if errorlevel 1 exit /b 1

exit /b 0

:check_openssl_binary
if not exist "%~1" (
	echo build-msvc: missing binary "%~1" 1>&2
	exit /b 1
)
dumpbin /nologo /dependents "%~1" > build\openssl_dependents.txt
if errorlevel 1 exit /b 1
findstr /I /C:"%OPENSSL_DLL%" build\openssl_dependents.txt >nul
if errorlevel 1 (
	echo build-msvc: "%~1" does not depend on %OPENSSL_DLL% 1>&2
	exit /b 1
)
del /q build\openssl_dependents.txt
echo build-msvc: %~1 depends on %OPENSSL_DLL%
exit /b 0
