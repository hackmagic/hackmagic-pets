@echo off
setlocal enabledelayedexpansion
rem ============================================================
rem hackmagic-pets one-click start script (Windows CMD/BAT)
rem Features: env check / port conflict auto-switch / compile check / start services
rem
rem Usage:
rem   start.bat              full start (double-click friendly)
rem   start.bat check        only check env/port/compile
rem   start.bat skip-init    skip dependency install
rem   start.bat no-ai        skip AI service
rem ============================================================

set "ROOT=%~dp0"

rem ---------- parse args ----------
set "CHECK="
set "SKIP_INIT="
set "NO_AI="
for %%a in (%*) do (
    if /i "%%a"=="check" set "CHECK=1"
    if /i "%%a"=="skip-init" set "SKIP_INIT=1"
    if /i "%%a"=="no-ai" set "NO_AI=1"
)

rem ---------- defaults ----------
set "PORT_BACKEND=8080"
set "PORT_FRONTEND=1420"
set "PORT_AI=8001"

rem ---------- 1. environment check ----------
echo.
echo ==^> Checking environment

set "ENV_OK=1"

where cargo >nul 2>nul
if errorlevel 1 (echo   [ERROR] Rust/cargo not found & set "ENV_OK=0") else (
    for /f "tokens=3" %%v in ('cargo --version 2^>nul') do echo   [OK] Rust %%v
)
where node >nul 2>nul
if errorlevel 1 (echo   [ERROR] Node.js not found & set "ENV_OK=0") else (
    for /f %%v in ('node --version 2^>nul') do echo   [OK] Node %%v
)
where npm >nul 2>nul
if errorlevel 1 (echo   [ERROR] npm not found & set "ENV_OK=0") else (
    for /f %%v in ('npm --version 2^>nul') do echo   [OK] npm %%v
)
where python >nul 2>nul
if errorlevel 1 (echo   [ERROR] Python not found & set "ENV_OK=0") else (
    for /f "tokens=2" %%v in ('python --version 2^>nul') do echo   [OK] Python %%v
)

if not "%ENV_OK%"=="1" (
    echo   Please install Rust / Node / Python first.
    pause
    exit /b 1
)

rem ---------- 2. port detect (auto-switch) ----------
echo.
echo ==^> Port conflict detection (auto-switch)

call :get_free_port %PORT_BACKEND% PORT_BACKEND "backend"
call :get_free_port %PORT_FRONTEND% PORT_FRONTEND "frontend"
call :get_free_port %PORT_AI% PORT_AI "AI service"

echo   [OK] Ports: backend=%PORT_BACKEND% frontend=%PORT_FRONTEND% ai=%PORT_AI%

rem ---------- 3. init deps ----------
if not defined SKIP_INIT (
    echo.
    echo ==^> Installing dependencies
    echo   npm install ^(client^)...
    pushd "%ROOT%client"
    call npm install >nul 2>nul
    popd
    echo   pip install ^(ai-service^)...
    pushd "%ROOT%ai-service"
    python -m pip install -r requirements.txt >nul 2>nul
    popd
    echo   [OK] Dependencies ready
)

rem ---------- 4. compile check ----------
echo.
echo ==^> Compile check
set "BUILD_OK=1"

echo   backend cargo check...
pushd "%ROOT%server"
call cargo check >nul 2>nul
if errorlevel 1 (echo   [ERROR] backend compile failed & set "BUILD_OK=0") else echo   [OK] backend OK
popd

echo   frontend tsc...
pushd "%ROOT%client"
call npx tsc --noEmit >nul 2>nul
if errorlevel 1 (echo   [ERROR] frontend type check failed & set "BUILD_OK=0") else echo   [OK] frontend OK
popd

echo   AI service syntax...
pushd "%ROOT%ai-service"
python -m py_compile app/main.py app/studio.py app/routers/ai.py app/routers/studio.py app/routers/quality.py app/routers/observability.py >nul 2>nul
if errorlevel 1 (echo   [ERROR] AI syntax check failed & set "BUILD_OK=0") else echo   [OK] AI OK
popd

if not "%BUILD_OK%"=="1" (
    echo   Compile check FAILED. Fix errors first.
    if defined CHECK (pause & exit /b 1)
)

if defined CHECK (
    echo.
    echo ==^> Check complete
    if "%BUILD_OK%"=="1" (
        echo   [OK] Env: OK ^| Ports: backend=%PORT_BACKEND% frontend=%PORT_FRONTEND% ai=%PORT_AI% ^| Compile: PASS
    ) else (
        echo   [ERROR] Compile check FAILED
    )
    pause
    exit /b 0
)

rem ---------- 5. start services ----------
echo.
echo ==^> Starting services

rem backend
if not defined NO_BACKEND (
    echo   starting backend ^(server^) @ %PORT_BACKEND% ...
    set "APP_PORT=%PORT_BACKEND%"
    start "pets-server" /min cmd /c "cd /d %ROOT%server && cargo run"
)

rem ai service
if not defined NO_AI (
    echo   starting AI service @ %PORT_AI% ...
    start "pets-ai" /min cmd /c "cd /d %ROOT%ai-service && python -m uvicorn app.main:app --host 0.0.0.0 --port %PORT_AI%"
)

rem frontend
if not defined NO_FRONTEND (
    echo   starting frontend @ %PORT_FRONTEND% ...
    start "pets-frontend" /min cmd /c "cd /d %ROOT%client && npm run dev"
)

rem ---------- 6. summary ----------
echo.
echo ==^> All services started
echo.
echo   Frontend (Web):  http://localhost:%PORT_FRONTEND%
echo   Backend  (API):  http://localhost:%PORT_BACKEND%
echo   AI service:      http://localhost:%PORT_AI%
echo.
echo   You can open the frontend URL in browser.
echo   Close the started windows to stop services.
echo.
pause
exit /b 0

rem ============================================================
rem helper: find free port (auto increment)
rem %1 prefer port, %2 out var, %3 service name
rem ============================================================
:get_free_port
set "PREFER=%~1"
set "PORT=%PREFER%"
for /l %%i in (1,1,50) do (
    netstat -an | findstr /r /c:":!PORT! .*LISTENING" >nul 2>nul
    if errorlevel 1 goto :port_free
    set /a PORT+=1
)
echo   [WARN] %~3 no free port found
:port_free
if not "%PORT%"=="%PREFER%" echo   [WARN] %~3 default port %PREFER% in use, switched to %PORT%
set "%~2=%PORT%"
exit /b 0
