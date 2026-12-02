# Silent clean-install, start, reinstall (upgrade path) and uninstall check for the NSIS installer.
# Meant for a disposable Windows machine or CI runner. It touches %APPDATA%\com.msingi.accounting, so do NOT run it on a PC that holds real Msingi data.
param([Parameter(Mandatory = $true)][string]$Installer)
$ErrorActionPreference = "Stop"
$ident = "com.msingi.accounting"
$dataDirs = @("$env:APPDATA\$ident", "$env:LOCALAPPDATA\$ident")
$roots = @("$env:LOCALAPPDATA\Msingi Accounting", "$env:LOCALAPPDATA\Programs\Msingi Accounting", "$env:ProgramFiles\Msingi Accounting")
function Fail($m) { Write-Host "SMOKE TEST FAILED: $m"; exit 1 }
function FindApp { foreach ($r in $roots) { if (Test-Path $r) { $e = Get-ChildItem $r -Filter "*.exe" -File | Where-Object { $_.Name -notmatch "uninstall" } | Select-Object -First 1; if ($e) { return $e } } } return $null }
function FindDb { foreach ($d in $dataDirs) { $p = Join-Path $d "msingi.db"; if (Test-Path $p) { return $p } } return $null }

if (FindApp) { Fail "Msingi is already installed on this machine. Run this only on a clean test machine." }
if (FindDb) { Fail "A Msingi database already exists on this machine. Run this only on a clean test machine." }

Write-Host "1. Clean install"
Start-Process -FilePath $Installer -ArgumentList "/S" -Wait
$app = FindApp
if (-not $app) { Fail "no program found after install in: $($roots -join '; ')" }
Write-Host "   installed: $($app.FullName)"

Write-Host "2. First start creates the database"
$p = Start-Process -FilePath $app.FullName -PassThru
$deadline = (Get-Date).AddSeconds(60); $db = $null
while ((Get-Date) -lt $deadline -and -not $db) { Start-Sleep -Seconds 2; if ($p.HasExited) { Fail "the program closed by itself (exit code $($p.ExitCode))" }; $db = FindDb }
if (-not $db) { Stop-Process -Id $p.Id -Force; Fail "no msingi.db appeared within 60 seconds" }
Start-Sleep -Seconds 5
Stop-Process -Id $p.Id -Force -ErrorAction SilentlyContinue
Get-Process | Where-Object { $_.Path -eq $app.FullName } | Stop-Process -Force -ErrorAction SilentlyContinue
Start-Sleep -Seconds 3
$before = (Get-FileHash -Algorithm SHA256 $db).Hash
Write-Host "   database: $db"

Write-Host "3. Reinstall over the top (upgrade path)"
Start-Process -FilePath $Installer -ArgumentList "/S" -Wait
if (-not (FindApp)) { Fail "program missing after reinstall" }
if (-not (Test-Path $db)) { Fail "database was removed by the reinstall" }
if ((Get-FileHash -Algorithm SHA256 $db).Hash -ne $before) { Fail "database changed during the reinstall" }

Write-Host "4. Uninstall keeps the data"
$un = Get-ChildItem (Split-Path (FindApp).FullName) -Filter "uninstall*.exe" -File | Select-Object -First 1
if (-not $un) { Fail "no uninstaller found" }
Start-Process -FilePath $un.FullName -ArgumentList "/S" -Wait
Start-Sleep -Seconds 3
if (-not (Test-Path $db)) { Fail "the database was deleted by the uninstaller" }
Write-Host "SMOKE TEST PASSED"
exit 0
