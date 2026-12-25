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
if "%OPENSSL_VERSION%"=="" (
	echo build-openssl: cannot determine OpenSSL version from %OPENSSL_ARCHIVE% 1>&2
	exit /b 1
)

if exist "%PREFIX%\include\openssl\evp.h" (
	if exist "%PREFIX%\lib\libcrypto.lib" if exist "%PREFIX%\bin\libcrypto-3-x64.dll" (
		findstr /X /C:"%OPENSSL_VERSION%" "%PREFIX%\.apus-version" >nul 2>&1 && goto done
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
perl Configure VC-WIN64A no-asm shared no-tests no-apps no-docs no-dtls no-ssl3 no-tls1 no-tls1_1 no-tls1_3 no-srtp no-quic no-srp no-ct no-comp no-ocsp no-cmp no-ts no-http no-sock no-dgram no-sctp no-aria no-bf no-camellia no-cast no-des no-idea no-md4 no-mdc2 no-rc2 no-rc4 no-rc5 no-rmd160 no-seed no-whirlpool no-sm2 no-sm3 no-sm4 no-chacha no-poly1305 no-siv no-ocb no-ec2m no-ecx no-dh no-dsa no-psk no-async no-ui-console no-engine no-legacy no-weak-ssl-ciphers --prefix="%PREFIX_FLAG%" --libdir=lib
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
> "%PREFIX%\.apus-version" echo %OPENSSL_VERSION%

:done
exit /b 0
