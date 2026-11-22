# ============================================================
# hackmagic-pets local one-click start script (Windows)
# Features: env check / port conflict detect(auto switch) / compile check / start services
#
# Usage:
#   .\start.ps1              # full start
#   .\start.ps1 -Check       # only check env/port/compile
#   .\start.ps1 -SkipInit    # skip dependency install
#   .\start.ps1 -NoAI        # skip AI service
# ============================================================

param(
    [switch]$Check,
    [switch]$SkipInit,
    [switch]$NoFrontend,
    [switch]$NoBackend,
    [switch]$NoAI
)

$Root = $PSScriptRoot

function Write-Step($msg) { Write-Host "`n==> $msg" -ForegroundColor Cyan }
function Write-Ok($msg) { Write-Host "  [OK] $msg" -ForegroundColor Green }
function Write-Warn($msg) { Write-Host "  [WARN] $msg" -ForegroundColor Yellow }
function Write-Err($msg) { Write-Host "  [ERROR] $msg" -ForegroundColor Red }

$PortBackend = 8080
$PortFrontend = 1420
$PortAI = 8001

function Test-PortInUse([int]$port) {
    # 优先 Get-NetTCPConnection（PS5.1+），失败时用 netstat
    try {
        $conn = Get-NetTCPConnection -LocalPort $port -State Listen -ErrorAction SilentlyContinue
        if ($conn) { return $true }
    } catch {
        $out = netstat -an 2>$null | Select-String ":$port\s+.*LISTENING"
        if ($out) { return $true }
    }
    return $false
}

function Get-FreePort([int]$prefer, [string]$service) {
    $port = $prefer
    for ($i = 0; $i -lt 50; $i++) {
        if (-not (Test-PortInUse $port)) {
            if ($port -ne $prefer) { Write-Warn "$service default port $prefer in use, switched to $port" }
            return $port
        }
        $port++
    }
    Write-Warn "$service no free port found"
    return $prefer
}

# 1. Env check
Write-Step "Checking environment"
$envOK = $true

function Test-Cmd($name, $cmd, $argsList) {
    try {
        $out = & $cmd @argsList 2>$null | Select-Object -First 1
        Write-Ok "$name installed ($out)"
        return $true
    } catch {
        Write-Err "$name not found"
        return $false
    }
}

if (-not (Test-Cmd "Cargo/Rust" "cargo" @("--version"))) { $envOK = $false }
if (-not (Test-Cmd "Node.js" "node" @("--version"))) { $envOK = $false }
if (-not (Test-Cmd "npm" "npm" @("--version"))) { $envOK = $false }
if (-not (Test-Cmd "Python" "python" @("--version"))) { $envOK = $false }

if (-not $envOK) {
    Write-Err "Environment incomplete. Please install Rust/Node/Python first."
    exit 1
}

# 1.1 Production credential readiness (warn only, never blocks local dev).
# The server no longer ships a default admin password: without ADMIN_PASSWORD
# no admin account is created and the admin panel cannot be used.
if (-not $env:ADMIN_PASSWORD) {
    Write-Warn "ADMIN_PASSWORD not set: no admin account will be created (admin panel unavailable)."
}
if (-not $env:JWT_SECRET) {
    Write-Warn "JWT_SECRET not set: using the development default, replace it in production."
}
if (-not $env:PAYMENT_WEBHOOK_SECRET) {
    Write-Warn "PAYMENT_WEBHOOK_SECRET not set: payment callbacks will be rejected with 503 (intended safe default)."
}
if (-not $env:AI_API_KEY) {
    Write-Warn "AI_API_KEY not set: online AI falls back to local/simulated generation (/ai/health reports degraded)."
}
if (-not $env:STRIPE_SECRET_KEY -and -not $env:ALIPAY_APP_ID -and -not $env:WECHAT_MCH_ID) {
    Write-Warn "No real payment channel configured: payments use mock, local demo only."
}

# 2. Port detect
Write-Step "Port conflict detection (auto-switch)"
$PortBackend = Get-FreePort $PortBackend "backend"
$PortFrontend = Get-FreePort $PortFrontend "frontend"
$PortAI = Get-FreePort $PortAI "AI service"
Write-Ok "Ports: backend=$PortBackend frontend=$PortFrontend ai=$PortAI"

# 3. Init deps
if (-not $SkipInit) {
    Write-Step "Installing dependencies"
    Write-Host "  npm install (client)..."
    Push-Location "$Root\client"
    & npm install 2>$null
    if ($LASTEXITCODE -ne 0) { Write-Warn "client deps may have warnings" }
    Pop-Location

    Write-Host "  pip install (ai-service)..."
    Push-Location "$Root\ai-service"
    & python -m pip install -r requirements.txt 2>$null
    if ($LASTEXITCODE -ne 0) { Write-Warn "AI deps install failed, will degrade" }
    Pop-Location
    Write-Ok "Dependencies ready"
}

# 4. Compile check
Write-Step "Compile check"
$buildOK = $true

Write-Host "  backend cargo check..."
Push-Location "$Root\server"
& cargo check 2>$null
if ($LASTEXITCODE -ne 0) { Write-Err "backend compile failed"; $buildOK = $false } else { Write-Ok "backend OK" }
Pop-Location

Write-Host "  frontend tsc..."
Push-Location "$Root\client"
& npx tsc --noEmit 2>$null
if ($LASTEXITCODE -ne 0) { Write-Err "frontend type check failed"; $buildOK = $false } else { Write-Ok "frontend OK" }
Pop-Location

Write-Host "  AI service syntax..."
Push-Location "$Root\ai-service"
& python -m py_compile app/main.py app/studio.py app/routers/ai.py app/routers/studio.py app/routers/quality.py app/routers/observability.py 2>$null
if ($LASTEXITCODE -ne 0) { Write-Err "AI syntax check failed"; $buildOK = $false } else { Write-Ok "AI OK" }
Pop-Location

if (-not $buildOK) {
    Write-Err "Compile check failed. Fix errors first."
    if ($Check) { exit 1 }
    Write-Warn "Continue starting anyway (may fail)"
}

if ($Check) {
    Write-Step "Check complete"
    Write-Ok "Env: OK | Ports: backend=$PortBackend frontend=$PortFrontend ai=$PortAI | Compile: $(if ($buildOK) {'PASS'} else {'FAIL'})"
    exit $(if ($buildOK) { 0 } else { 1 })
}

# 5. Start services
Write-Step "Starting services"

if (-not $NoBackend) {
    Write-Host "  starting backend (server) @ $PortBackend ..."
    Push-Location "$Root\server"
    $env:APP_PORT = "$PortBackend"
    $backendJob = Start-Job -ScriptBlock {
        Set-Location $using:Root
        Push-Location "$using:Root\server"
        cargo run 2>&1
    }
    Start-Sleep -Seconds 8
    if (Get-NetTCPConnection -LocalPort $PortBackend -State Listen -ErrorAction SilentlyContinue) {
        Write-Ok "backend up at http://localhost:$PortBackend"
    } else {
        Write-Warn "backend starting (first compile takes time)"
    }
    Pop-Location
}

if (-not $NoAI) {
    Write-Host "  starting AI service (ai-service) @ $PortAI ..."
    Push-Location "$Root\ai-service"
    $aiJob = Start-Job -ScriptBlock {
        Set-Location "$using:Root\ai-service"
        & python -m uvicorn app.main:app --host 0.0.0.0 --port $using:PortAI 2>&1
    }
    Start-Sleep -Seconds 5
    if (Get-NetTCPConnection -LocalPort $PortAI -State Listen -ErrorAction SilentlyContinue) {
        Write-Ok "AI service up at http://localhost:$PortAI"
    } else {
        Write-Warn "AI service starting (or deps missing, client has fallback)"
    }
    Pop-Location
}

if (-not $NoFrontend) {
    Write-Host "  starting frontend (client) @ $PortFrontend ..."
    Push-Location "$Root\client"
    $frontendJob = Start-Job -ScriptBlock {
        Set-Location "$using:Root\client"
        npm run dev 2>&1
    }
    Start-Sleep -Seconds 6
    if (Get-NetTCPConnection -LocalPort $PortFrontend -State Listen -ErrorAction SilentlyContinue) {
        Write-Ok "frontend up at http://localhost:$PortFrontend"
    } else {
        Write-Warn "frontend starting"
    }
    Pop-Location
}

# 6. Summary
Write-Step "All services started"
Write-Host ""
Write-Host "  Frontend (Web):  http://localhost:$PortFrontend"
Write-Host "  Backend  (API):  http://localhost:$PortBackend"
Write-Host "  AI service:      http://localhost:$PortAI"
Write-Host ""
Write-Host "Press Ctrl+C to stop all services..." -ForegroundColor Yellow

if ($frontendJob -or $backendJob -or $aiJob) {
    try {
        while ($true) { Start-Sleep -Seconds 10 }
    } finally {
        if ($backendJob) { Stop-Job $backendJob -ErrorAction SilentlyContinue }
        if ($frontendJob) { Stop-Job $frontendJob -ErrorAction SilentlyContinue }
        if ($aiJob) { Stop-Job $aiJob -ErrorAction SilentlyContinue }
    }
}
