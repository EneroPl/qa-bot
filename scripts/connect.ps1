param([Parameter(Mandatory)][ValidatePattern('^[1-9]\d{0,15}$')][string]$OwnerId)
$ErrorActionPreference = 'Stop'
$env:PSModulePath = Join-Path $PSHOME 'Modules'
$folder = Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'Yourgood\qa-bot'
$secret = Read-Host 'Planfix read token' -AsSecureString
try {
    if ($secret.Length -lt 24 -or $secret.Length -gt 512) { throw 'Check the Planfix token length.' }
    [IO.Directory]::CreateDirectory($folder) | Out-Null
    [IO.File]::WriteAllText((Join-Path $folder 'planfix.dpapi'), (ConvertFrom-SecureString -SecureString $secret))
    [IO.File]::WriteAllText((Join-Path $folder 'settings.local.json'), (@{owner=$OwnerId} | ConvertTo-Json -Compress))
    Write-Output 'Owner configured. Planfix credential protected with Windows DPAPI.'
} finally {
    $secret.Dispose()
}
