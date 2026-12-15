@echo off
setlocal EnableExtensions
if not exist build mkdir build

set "OPENSSL_MODE=0"
if /I "%~1"=="openssl" set "OPENSSL_MODE=1"
if "%OPENSSL%"=="1" set "OPENSSL_MODE=1"
if "%WITH_OPENSSL%"=="1" set "OPENSSL_MODE=1"

set "INCLUDES=/Iparser3\src\lib\pa_apus_crypto /Iparser3\src\lib\argon2 /Iparser3\src\include /Iparser3\src\lib\md5 /Iparser3\src\classes /Iunit"
set "ARGON2_OBJ=build\argon2.obj build\blake2b.obj build\core.obj build\encoding.obj build\ref.obj build\thread.obj"
set "CIFRA_OBJ="
set "EXTRA_DEFINES="
set "OPENSSL_LINK="

if "%OPENSSL_MODE%"=="1" goto openssl_config

set "INCLUDES=/Iparser3\src\lib\cifra %INCLUDES%"
set "CIFRA_OBJ=build\aes.obj build\blockwise.obj build\chash.obj build\gcm.obj build\gf128.obj build\hmac.obj build\modes.obj build\sha256.obj"
set "CRYPTO_OBJ=build\pa_apus_crypto.obj build\pa_apus_crypto_cifra.obj"
goto config_done

:openssl_config
if "%OPENSSL_DIR%"=="" (
	echo build-msvc: OPENSSL=1 requires OPENSSL_DIR with include and lib directories 1>&2
	exit /b 1
)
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
>> build\openssl_version_probe.c echo APUS_OPENSSL_MAJOR=OPENSSL_VERSION_MAJOR
cl /nologo /EP /I"%OPENSSL_DIR%\include" build\openssl_version_probe.c > build\openssl_version_probe.txt
if errorlevel 1 (
	echo build-msvc: failed to probe OpenSSL headers in "%OPENSSL_DIR%\include" 1>&2
	exit /b 1
)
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

set "CRYPTO_OBJ=build\pa_apus_crypto.obj build\pa_apus_crypto_openssl.obj"
set EXTRA_DEFINES=/DWITH_OPENSSL /I"%OPENSSL_DIR%\include"
set OPENSSL_LINK="%OPENSSL_LIB%"
goto config_done

:config_done
if "%OPENSSL_MODE%"=="1" goto skip_cifra_sources
cl /nologo /c /TC /O2 /W3 %INCLUDES% /Fo:build\ ^
 parser3\src\lib\cifra\aes.c parser3\src\lib\cifra\blockwise.c parser3\src\lib\cifra\chash.c parser3\src\lib\cifra\gcm.c ^
 parser3\src\lib\cifra\gf128.c parser3\src\lib\cifra\hmac.c parser3\src\lib\cifra\modes.c parser3\src\lib\cifra\sha256.c
if errorlevel 1 exit /b 1
:skip_cifra_sources

cl /nologo /c /TC /O2 /W3 /DARGON2_NO_THREADS %INCLUDES% /Fo:build\ ^
 parser3\src\lib\argon2\argon2.c parser3\src\lib\argon2\blake2b.c parser3\src\lib\argon2\core.c ^
 parser3\src\lib\argon2\encoding.c parser3\src\lib\argon2\ref.c parser3\src\lib\argon2\thread.c
if errorlevel 1 exit /b 1

cl /nologo /c /TP /EHsc /O2 /W3 %INCLUDES% %EXTRA_DEFINES% /Fo:build\pa_apus_crypto.obj parser3\src\lib\pa_apus_crypto\pa_apus_crypto.C
if errorlevel 1 exit /b 1
if "%OPENSSL_MODE%"=="1" goto compile_openssl_backend
cl /nologo /c /TP /EHsc /O2 /W3 %INCLUDES% %EXTRA_DEFINES% /Fo:build\pa_apus_crypto_cifra.obj parser3\src\lib\pa_apus_crypto\pa_apus_crypto_cifra.C
if errorlevel 1 exit /b 1
goto backend_done
:compile_openssl_backend
cl /nologo /c /TP /EHsc /O2 /W3 %INCLUDES% %EXTRA_DEFINES% /Fo:build\pa_apus_crypto_openssl.obj parser3\src\lib\pa_apus_crypto\pa_apus_crypto_openssl.C
if errorlevel 1 exit /b 1
:backend_done

cl /nologo /c /TP /EHsc /O2 /W3 %INCLUDES% %EXTRA_DEFINES% /Fo:build\test_apus_crypto.obj unit\test_apus_crypto.C
if errorlevel 1 exit /b 1
link /nologo /OUT:build\test_apus_crypto.exe %CRYPTO_OBJ% build\test_apus_crypto.obj %CIFRA_OBJ% %OPENSSL_LINK%
if errorlevel 1 exit /b 1
if "%OPENSSL_MODE%"=="0" goto skip_openssl_checks
dumpbin /nologo /symbols %CRYPTO_OBJ% > build\openssl_symbols.txt
if errorlevel 1 exit /b 1
findstr /I /C:"cf_" /C:"cifra" build\openssl_symbols.txt >nul
if not errorlevel 1 (
	echo build-msvc: cifra symbols found in OpenSSL unit objects 1>&2
	exit /b 1
)
del /q build\openssl_symbols.txt
dumpbin /nologo /dependents build\test_apus_crypto.exe > build\openssl_dependents.txt
if errorlevel 1 exit /b 1
findstr /I /C:"%OPENSSL_DLL%" build\openssl_dependents.txt >nul
if errorlevel 1 (
	echo build-msvc: build\test_apus_crypto.exe does not depend on %OPENSSL_DLL% 1>&2
	exit /b 1
)
del /q build\openssl_dependents.txt
echo build-msvc: OpenSSL backend symbols and DLL dependency OK
:skip_openssl_checks
build\test_apus_crypto.exe
if errorlevel 1 exit /b 1

cl /nologo /c /TP /EHsc /O2 /W3 %INCLUDES% %EXTRA_DEFINES% /Fo:build\test_vectors.obj unit\test_vectors.C
if errorlevel 1 exit /b 1
link /nologo /OUT:build\test_vectors.exe %CRYPTO_OBJ% build\test_vectors.obj %CIFRA_OBJ% %OPENSSL_LINK%
if errorlevel 1 exit /b 1
build\test_vectors.exe
if errorlevel 1 exit /b 1

cl /nologo /c /TP /EHsc /O2 /W3 %INCLUDES% %EXTRA_DEFINES% /Fo:build\test_legacy.obj unit\test_legacy.C
if errorlevel 1 exit /b 1
link /nologo /OUT:build\test_legacy.exe %CRYPTO_OBJ% build\test_legacy.obj %CIFRA_OBJ% %OPENSSL_LINK%
if errorlevel 1 exit /b 1
build\test_legacy.exe
if errorlevel 1 exit /b 1

if "%OPENSSL_MODE%"=="1" goto skip_cifra_tests
cl /nologo /c /TP /EHsc /O2 /W3 %INCLUDES% %EXTRA_DEFINES% /Fo:build\test_cifra_primitives.obj unit\test_cifra_primitives.C
if errorlevel 1 exit /b 1
link /nologo /OUT:build\test_cifra_primitives.exe build\test_cifra_primitives.obj %CIFRA_OBJ%
if errorlevel 1 exit /b 1
build\test_cifra_primitives.exe
if errorlevel 1 exit /b 1
:skip_cifra_tests

cl /nologo /c /TP /EHsc /O2 /W3 %INCLUDES% %EXTRA_DEFINES% /Fo:build\test_framework.obj unit\test_framework.C
if errorlevel 1 exit /b 1
link /nologo /OUT:build\test_framework.exe build\test_framework.obj
if errorlevel 1 exit /b 1
build\test_framework.exe
if errorlevel 1 exit /b 1

cl /nologo /c /TP /EHsc /O2 /W3 %INCLUDES% %EXTRA_DEFINES% /Fo:build\test_apus_crypto_policy.obj unit\test_apus_crypto_policy.C
if errorlevel 1 exit /b 1
link /nologo /OUT:build\test_apus_crypto_policy.exe build\test_apus_crypto_policy.obj
if errorlevel 1 exit /b 1
build\test_apus_crypto_policy.exe
if errorlevel 1 exit /b 1

cl /nologo /c /TP /EHsc /O2 /W3 %INCLUDES% %EXTRA_DEFINES% /Fo:build\test_argon2.obj unit\test_argon2.C
if errorlevel 1 exit /b 1
link /nologo /OUT:build\test_argon2.exe build\test_argon2.obj %ARGON2_OBJ%
if errorlevel 1 exit /b 1
build\test_argon2.exe
if errorlevel 1 exit /b 1

cl /nologo /c /TP /EHsc /O2 /W3 %INCLUDES% %EXTRA_DEFINES% /Fo:build\test_wipe.obj unit\test_wipe.C
if errorlevel 1 exit /b 1
link /nologo /OUT:build\test_wipe.exe build\test_wipe.obj
if errorlevel 1 exit /b 1
build\test_wipe.exe
if errorlevel 1 exit /b 1

cl /nologo /c /TP /EHsc /O2 /W3 %INCLUDES% %EXTRA_DEFINES% /Fo:build\test_version.obj unit\test_version.C
if errorlevel 1 exit /b 1
link /nologo /OUT:build\test_version.exe build\test_version.obj
if errorlevel 1 exit /b 1
build\test_version.exe
if errorlevel 1 exit /b 1

cl /nologo /c /TP /EHsc /O2 /W3 %INCLUDES% %EXTRA_DEFINES% /Fo:build\pa_os.obj parser3\src\main\pa_os.C
if errorlevel 1 exit /b 1
cl /nologo /c /TP /EHsc /O2 /W3 %INCLUDES% %EXTRA_DEFINES% /Fo:build\test_timer.obj unit\test_timer.C
if errorlevel 1 exit /b 1
link /nologo /OUT:build\test_timer.exe build\test_timer.obj build\pa_os.obj
if errorlevel 1 exit /b 1
build\test_timer.exe
if errorlevel 77 exit /b 0
if errorlevel 1 exit /b 1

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
