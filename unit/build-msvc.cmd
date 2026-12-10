@echo off
setlocal
if not exist build mkdir build

cl /nologo /O2 /W3 /EHsc /Iparser3\src\lib\cifra /Iparser3\src\lib\pa_apus_crypto /Iunit /Fo:build\ /Fe:build\test_apus_crypto.exe ^
 parser3\src\lib\cifra\aes.c parser3\src\lib\cifra\blockwise.c parser3\src\lib\cifra\chash.c parser3\src\lib\cifra\gcm.c ^
 parser3\src\lib\cifra\gf128.c parser3\src\lib\cifra\hmac.c parser3\src\lib\cifra\modes.c parser3\src\lib\cifra\sha256.c ^
 parser3\src\lib\pa_apus_crypto\pa_apus_crypto.C unit\test_apus_crypto.C
if errorlevel 1 exit /b 1
build\test_apus_crypto.exe
if errorlevel 1 exit /b 1

cl /nologo /O2 /W3 /EHsc /Iparser3\src\lib\cifra /Iparser3\src\lib\pa_apus_crypto /Iunit /Fo:build\ /Fe:build\test_vectors.exe ^
 parser3\src\lib\cifra\aes.c parser3\src\lib\cifra\blockwise.c parser3\src\lib\cifra\chash.c parser3\src\lib\cifra\gcm.c ^
 parser3\src\lib\cifra\gf128.c parser3\src\lib\cifra\hmac.c parser3\src\lib\cifra\modes.c parser3\src\lib\cifra\sha256.c ^
 parser3\src\lib\pa_apus_crypto\pa_apus_crypto.C unit\test_vectors.C
if errorlevel 1 exit /b 1
build\test_vectors.exe
