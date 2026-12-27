<#
.SYNOPSIS
  Mengisi atau mengganti satu variabel di .env beberapa backend One KYC.

.EXAMPLE
  & "$KIT\tools\set-env.ps1" -Root C:\onekyc -Targets A,B -Key KYC_REGISTRY_ADDRESS -Value 0x5FbDB...

.NOTES
  Target: A = Bank A, B = Bank B, CP = Customer Portal.
  File ditulis sebagai UTF-8 TANPA BOM (BOM membuat dotenv gagal membaca
  variabel pertama). Akhir baris (CRLF/LF) dipertahankan.
#>
param(
  [Parameter(Mandatory = $true)][string]$Root,
  [Parameter(Mandatory = $true)][string]$Key,
  [Parameter(Mandatory = $true)][AllowEmptyString()][string]$Value,
  [string[]]$Targets = @('A', 'B', 'CP')
)

$dirs = @{
  'A'  = 'TA-Bank-A-Portal-BE-main'
  'B'  = 'TA-Bank-B-Portal-BE-main'
  'CP' = 'TA-Customer-Portal-BE-main'
}
$utf8NoBom = New-Object System.Text.UTF8Encoding $false

foreach ($t in $Targets) {
  $name = $dirs[$t.ToUpper()]
  if (-not $name) { Write-Error "Target tidak dikenal: $t (gunakan A, B, CP)"; continue }
  $file = Join-Path (Join-Path $Root $name) '.env'
  if (-not (Test-Path -LiteralPath $file)) { Write-Error "Tidak ditemukan: $file"; continue }

  # ReadAllText membuang BOM bila ada
  $text = [System.IO.File]::ReadAllText($file)
  if ($text.Contains("`r`n")) { $nl = "`r`n" } else { $nl = "`n" }
  $line = "$Key=$Value"
  $pattern = '(?m)^[ \t]*' + [regex]::Escape($Key) + '[ \t]*=.*?(?=\r?$)'

  if ([regex]::IsMatch($text, $pattern)) {
    $text = [regex]::Replace($text, $pattern, { param($m) $line })
    $action = 'diganti'
  } else {
    if ($text.Length -gt 0 -and -not $text.EndsWith("`n")) { $text += $nl }
    $text += $line + $nl
    $action = 'ditambahkan'
  }
  [System.IO.File]::WriteAllText($file, $text, $utf8NoBom)
  Write-Host ("{0,-28} {1} = {2} ({3})" -f $name, $Key, $Value, $action)
}
