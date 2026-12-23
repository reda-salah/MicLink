@echo off
setlocal

set "SCRIPT_DIR=%~dp0"
set "CSC=%SystemRoot%\Microsoft.NET\Framework64\v4.0.30319\csc.exe"
if not exist "%CSC%" set "CSC=%SystemRoot%\Microsoft.NET\Framework\v4.0.30319\csc.exe"

if not exist "%CSC%" (
  echo ERROR: .NET Framework 4.x C# compiler ^(csc.exe^) was not found on this PC.
  exit /b 1
)

set "OUT_EXE=%SCRIPT_DIR%MicLinkSetup.exe"
set "ICON_FILE=%SCRIPT_DIR%app.ico"

echo Building MicLinkSetup.exe...
if exist "%ICON_FILE%" (
  "%CSC%" /nologo /target:winexe /platform:x64 /optimize+ ^
    /win32icon:"%ICON_FILE%" ^
    /out:"%OUT_EXE%" ^
    /r:System.dll ^
    /r:System.Drawing.dll ^
    /r:System.Windows.Forms.dll ^
    /r:System.IO.Compression.dll ^
    /r:System.IO.Compression.FileSystem.dll ^
    "%SCRIPT_DIR%CoreAudioInterop.cs" ^
    "%SCRIPT_DIR%Program.cs"
) else (
  echo Warning: app.ico not found; building without embedded icon.
  "%CSC%" /nologo /target:winexe /platform:x64 /optimize+ ^
    /out:"%OUT_EXE%" ^
    /r:System.dll ^
    /r:System.Drawing.dll ^
    /r:System.Windows.Forms.dll ^
    /r:System.IO.Compression.dll ^
    /r:System.IO.Compression.FileSystem.dll ^
    "%SCRIPT_DIR%CoreAudioInterop.cs" ^
    "%SCRIPT_DIR%Program.cs"
)

if errorlevel 1 (
  echo Build failed.
  exit /b 1
)

echo.
echo Built successfully: %OUT_EXE%
echo Optional: place a "helper-config.txt" file next to MicLinkSetup.exe containing your MicLink URL.
endlocal
