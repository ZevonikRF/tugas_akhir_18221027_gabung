<#
.SYNOPSIS
  Mengganti arsitektur yang diuji di ketiga backend sekaligus.

.EXAMPLE
  & "$KIT\tools\set-mode.ps1" -Root C:\onekyc -Mode central         # as-is
  & "$KIT\tools\set-mode.ps1" -Root C:\onekyc -Mode per_recipient   # to-be

.NOTES
  Layanan yang sedang berjalan harus di-restart agar mode baru terbaca.
#>
param(
  [Parameter(Mandatory = $true)][string]$Root,
  [Parameter(Mandatory = $true)][ValidateSet('central', 'per_recipient')][string]$Mode
)

& (Join-Path $PSScriptRoot 'set-env.ps1') -Root $Root -Targets A, B, CP -Key KEY_MODE -Value $Mode

if (Test-Path Env:KEY_MODE) {
  Remove-Item Env:KEY_MODE
  Write-Host 'Variabel KEY_MODE di terminal ini dihapus agar tidak mengalahkan .env.'
}
Write-Host "KEY_MODE = $Mode. Restart semua layanan (stop-port.ps1 lalu start-all.ps1)."
