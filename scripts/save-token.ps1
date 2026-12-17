$ErrorActionPreference = 'Stop'
$env:PSModulePath = Join-Path $PSHOME 'Modules'
$folder = Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'Yourgood\qa-bot'
$path = Join-Path $folder 'telegram.dpapi'
$secret = Read-Host 'Telegram bot token' -AsSecureString
try {
    if ($secret.Length -lt 30) { throw 'Token is too short.' }
    [IO.Directory]::CreateDirectory($folder) | Out-Null
    [IO.File]::WriteAllText($path, (ConvertFrom-SecureString -SecureString $secret))
    Write-Output 'Saved with Windows DPAPI for the current user.'
} finally {
    $secret.Dispose()
}
