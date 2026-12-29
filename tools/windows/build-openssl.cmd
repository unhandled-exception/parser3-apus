@echo off
rem Build the vendored OpenSSL 3.5 into lib\openssl with MSVC.
rem Used by unit\build-msvc.cmd; mirrors tools/apus/vendored.sh flags.
rem Requires Perl, nmake and the MSVC environment (vcvars).
setlocal EnableExtensions
if not "%~1"=="" (
	echo build-openssl: unexpected argument "%~1"; no options are accepted 1>&2
	exit /b 1
)

for %%I in ("%~dp0..\..") do set "ROOT=%%~fI"
set "PREFIX=%ROOT%\lib\openssl"
set "PREFIX_FLAG=%PREFIX:\=/%"

set "OPENSSL_FLAGS="
for /f "usebackq eol=# delims=" %%L in ("%ROOT%\tools\apus\openssl-flags.txt") do set "OPENSSL_FLAGS=%%L"
if not defined OPENSSL_FLAGS (
	echo build-openssl: cannot read tools\apus\openssl-flags.txt 1>&2
	exit /b 1
)

set "OPENSSL_ARCHIVE="
for %%F in ("%ROOT%\lib_src\openssl-*.tar.gz") do (
	if defined OPENSSL_ARCHIVE (
		echo build-openssl: expected exactly one lib_src\openssl-*.tar.gz 1>&2
		exit /b 1
	)
	set "OPENSSL_ARCHIVE=%%~nxF"
)
if not defined OPENSSL_ARCHIVE (
	echo build-openssl: lib_src\openssl-*.tar.gz not found 1>&2
	exit /b 1
)
set "OPENSSL_VERSION=%OPENSSL_ARCHIVE:openssl-=%"
set "OPENSSL_VERSION=%OPENSSL_VERSION:.tar.gz=%"
if "%OPENSSL_VERSION:~0,1%"=="v" set "OPENSSL_VERSION=%OPENSSL_VERSION:~1%"
if "%OPENSSL_VERSION%"=="" (
	echo build-openssl: cannot determine OpenSSL version from %OPENSSL_ARCHIVE% 1>&2
	exit /b 1
)

set "OPENSSL_STAMP=%OPENSSL_VERSION% %OPENSSL_FLAGS%"
set "EXPECTED_SHA256="
for /f "tokens=1" %%A in ('findstr /L /C:"%OPENSSL_ARCHIVE%" "%ROOT%\lib_src\SHA256SUMS" 2^>nul') do if not defined EXPECTED_SHA256 set "EXPECTED_SHA256=%%A"
if not defined EXPECTED_SHA256 (
	echo build-openssl: no checksum for %OPENSSL_ARCHIVE% in lib_src\SHA256SUMS 1>&2
	exit /b 1
)
set "ACTUAL_SHA256="
for /f "usebackq delims=" %%H in (`perl "%ROOT%\tools\windows\sha256.pl" "%ROOT%\lib_src\%OPENSSL_ARCHIVE%"`) do set "ACTUAL_SHA256=%%H"
if /I not "%ACTUAL_SHA256%"=="%EXPECTED_SHA256%" (
	echo build-openssl: checksum mismatch for %OPENSSL_ARCHIVE% 1>&2
	exit /b 1
)

if exist "%PREFIX%\include\openssl\evp.h" (
	if exist "%PREFIX%\lib\libcrypto.lib" if exist "%PREFIX%\bin\libcrypto-3-x64.dll" (
		findstr /X /C:"%OPENSSL_STAMP%" "%PREFIX%\.apus-version" >nul 2>&1 && goto done
	)
)

for %%T in (perl nmake tar) do (
	where /q %%T
	if errorlevel 1 (
		echo build-openssl: %%T not found; run from the MSVC environment with Perl and tar in PATH 1>&2
		exit /b 1
	)
)

if exist "%PREFIX%" rmdir /s /q "%PREFIX%"
set "WORK=%ROOT%\build\vendor"
if exist "%WORK%\openssl-%OPENSSL_VERSION%" rmdir /s /q "%WORK%\openssl-%OPENSSL_VERSION%"
if not exist "%WORK%" mkdir "%WORK%"
tar -xf "%ROOT%\lib_src\openssl-%OPENSSL_VERSION%.tar.gz" -C "%WORK%"
if errorlevel 1 (
	echo build-openssl: cannot unpack openssl-%OPENSSL_VERSION%.tar.gz 1>&2
	exit /b 1
)
if not exist "%WORK%\openssl-%OPENSSL_VERSION%" (
	echo build-openssl: openssl-%OPENSSL_VERSION%.tar.gz did not contain openssl-%OPENSSL_VERSION% 1>&2
	exit /b 1
)

pushd "%WORK%\openssl-%OPENSSL_VERSION%"
perl Configure VC-WIN64A no-asm %OPENSSL_FLAGS% --prefix="%PREFIX_FLAG%" --libdir=lib
if errorlevel 1 (
	popd
	echo build-openssl: OpenSSL configure failed 1>&2
	exit /b 1
)
nmake /NOLOGO build_libs
if errorlevel 1 (
	popd
	echo build-openssl: OpenSSL build failed 1>&2
	exit /b 1
)
nmake /NOLOGO install_dev
if errorlevel 1 (
	popd
	echo build-openssl: OpenSSL install failed 1>&2
	exit /b 1
)
popd
rmdir /s /q "%WORK%\openssl-%OPENSSL_VERSION%" 2>nul
> "%PREFIX%\.apus-version" echo %OPENSSL_STAMP%

:done
exit /b 0
