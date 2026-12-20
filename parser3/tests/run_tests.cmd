@echo off
echo The system timezone should be GMT+3!

if not defined PARSER_DIR set "PARSER_DIR=..\..\build\windows\parser3\src\targets\cgi"
if not defined PARSER_EXECUTABLE set "PARSER_EXECUTABLE=parser3.exe"
set CYGWIN=nodosfilewarning
if not defined DIFF_EXECUTABLE set "DIFF_EXECUTABLE=diff.exe -b"
if defined DIFF_DIR if not "%DIFF_EXECUTABLE:~1,1%"==":" if not "%DIFF_EXECUTABLE:~0,1%"=="\" set "DIFF_EXECUTABLE=%DIFF_DIR%\%DIFF_EXECUTABLE%"
if not defined PARSER_CONFIG set "PARSER_CONFIG=results\auto.p"
set RUN_PARSER=run_parser.cmd

del /Q "outputs\*.processed"

for %%f in (*.html) do ( call :outputs %%f %%~nf )

for %%f in (*.html) do ( call :compares %%f %%~nf )

goto :end


:outputs
echo %RUN_PARSER% %PARSER_DIR%\%PARSER_EXECUTABLE% %1 %PARSER_CONFIG% ^> outputs\%2.processed
(call %RUN_PARSER% %PARSER_DIR%\%PARSER_EXECUTABLE% %1 %PARSER_CONFIG%) > outputs\%2.processed
goto :end


:compares
echo %DIFF_EXECUTABLE% results\%2.processed outputs\%2.processed
%DIFF_EXECUTABLE% results\%2.processed outputs\%2.processed
goto :end



:end
