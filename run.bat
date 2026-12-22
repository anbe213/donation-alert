@echo off
title Donation Alert Studio - Control Panel
setlocal EnableDelayedExpansion

echo ==================================================
echo   KHOI DONG DONATION ALERT STUDIO (CONTROL PANEL)
echo ==================================================

:: Kiem tra xem Node.js da duoc cai dat chua
node -v >nul 2>&1
IF %ERRORLEVEL% NEQ 0 (
    echo Loi: May tinh cua ban chua cai dat Node.js.
    echo Vui long tai va cai dat Node.js tai: https://nodejs.org/
    pause
    exit /b
)

:: Kiem tra thu muc node_modules
IF NOT EXIST "node_modules\" (
    echo Phat hien ban chua cai dat thu vien...
    echo Dang cai dat cac thu vien can thiet. Chi chay 1 lan dau tien...
    call npm install
    echo Cai dat hoan tat!
)

:: Neu chua co .env thi tao tu .env.example (hoac file rong) de nguoi dung nhap ngay tren giao dien
IF NOT EXIST ".env" (
    IF EXIST ".env.example" (
        copy ".env.example" ".env" >nul
    ) ELSE (
        type nul > ".env"
    )
    echo Da tao file .env moi. Ban co the dien khoa API ngay trong tab Cai dat cua ung dung.
)

:: Doc PORT tu .env (mac dinh 3000)
set "APP_PORT=3000"
for /f "usebackq tokens=1,* delims==" %%A in (".env") do (
    if /i "%%A"=="PORT" (
        if not "%%B"=="" set "APP_PORT=%%B"
    )
)

:: Kiem tra thu vien Python (VieNeu-TTS) neu co Python
python --version >nul 2>&1
if %ERRORLEVEL% EQU 0 (
    python -c "import vieneu" 2>nul
    if %ERRORLEVEL% NEQ 0 (
        echo Dang cai dat thu vien VieNeu-TTS lan dau...
        pip install vieneu
    )
)

:: Mo giao dien Control Panel dang cua so App (Edge/Chrome --app) sau khi server san sang
echo Dang khoi dong giao dien Control Panel tai http://localhost:%APP_PORT%/ ...
start "" /b powershell -NoProfile -WindowStyle Hidden -Command "Start-Sleep -Seconds 2; $url='http://localhost:%APP_PORT%/'; $edgeExe=$null; $c=Get-Command msedge -ErrorAction SilentlyContinue; if ($c) { $edgeExe=$c.Source } else { foreach ($p in @(\"$env:ProgramFiles (x86)\Microsoft\Edge\Application\msedge.exe\", \"$env:ProgramFiles\Microsoft\Edge\Application\msedge.exe\")) { if (Test-Path $p) { $edgeExe=$p; break } } }; $chromeExe=$null; $c2=Get-Command chrome -ErrorAction SilentlyContinue; if ($c2) { $chromeExe=$c2.Source } else { foreach ($p in @(\"$env:ProgramFiles\Google\Chrome\Application\chrome.exe\", \"$env:ProgramFiles (x86)\Google\Chrome\Application\chrome.exe\")) { if (Test-Path $p) { $chromeExe=$p; break } } }; if ($edgeExe) { Start-Process -FilePath $edgeExe -ArgumentList \"--app=$url\",\"--window-size=1220,820\" } elseif ($chromeExe) { Start-Process -FilePath $chromeExe -ArgumentList \"--app=$url\",\"--window-size=1220,820\" } else { Start-Process $url }"

:: Chay server (tu dong dong CMD khi tat app; chi dung pause neu bi loi)
npm start
if %ERRORLEVEL% NEQ 0 (
    echo.
    echo Server da dung do loi (ma loi %ERRORLEVEL%).
    pause
)
exit /b %ERRORLEVEL%
