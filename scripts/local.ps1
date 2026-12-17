param([Parameter(Mandatory)][ValidateSet('start','status','stop')][string]$Action)
$ErrorActionPreference = 'Stop'
$env:PSModulePath = Join-Path $PSHOME 'Modules'
$root = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$entry = Join-Path $root 'src\index.js'
$logs = Join-Path $root '.run'
$bot = Get-CimInstance Win32_Process -Filter "Name='node.exe'" | Where-Object {
    $_.CommandLine -and $_.CommandLine.TrimEnd().EndsWith('"' + $entry + '" --local', [StringComparison]::OrdinalIgnoreCase)
}
if ($bot) {
    if ($Action -eq 'stop') {
        Stop-Process -Id $bot.ProcessId
        Write-Output 'Stopped local QA bot.'
    } else {
        Write-Output "Local QA bot running (PID $($bot.ProcessId))."
    }
    exit 0
}
if ($Action -ne 'start') {
    Write-Output 'Local QA bot stopped.'
    exit 0
}
$folder = Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'Yourgood\qa-bot'
$settings = Join-Path $folder 'settings.local.json'
if ((Test-Path -LiteralPath $settings) -and -not $env:QA_ORIGIN) {
    $profileData = Get-Content -LiteralPath $settings -Raw | ConvertFrom-Json
    $env:QA_OWNER_ID = $profileData.owner
    $env:QA_ORIGIN = 'http://127.0.0.1:18981'
    $env:QA_PORT = '18981'
    $env:QA_DATA = Join-Path $folder 'data'
    $env:QA_PLANFIX_ORIGIN = 'https://yourgoods.planfix.ru'
    $env:QA_PLANFIX_SOCKET = $null
    $protected = ConvertTo-SecureString -String ([IO.File]::ReadAllText((Join-Path $folder 'planfix.dpapi')))
    try {
        $env:QA_PLANFIX_TOKEN = [Net.NetworkCredential]::new('', $protected).Password
    } finally {
        $protected.Dispose()
    }
}
[IO.Directory]::CreateDirectory($logs) | Out-Null
$process = Start-Process -FilePath (Get-Command node.exe).Source -WindowStyle Hidden -PassThru `
    -ArgumentList @('"' + $entry + '" --local') -WorkingDirectory $root `
    -RedirectStandardOutput (Join-Path $logs 'bot.log') -RedirectStandardError (Join-Path $logs 'error.log')
if ($process.WaitForExit(3000)) { throw 'Bot exited. Check .run/error.log.' }
Write-Output "Started local QA bot (PID $($process.Id))."
