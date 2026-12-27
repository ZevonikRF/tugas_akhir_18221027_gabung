<#
.SYNOPSIS
  Menjalankan layanan backend One KYC, masing-masing di jendela PowerShell sendiri.

.EXAMPLE
  & "$KIT\tools\start-all.ps1" -Root C:\onekyc               # semua
  & "$KIT\tools\start-all.ps1" -Root C:\onekyc -Only CP      # hanya Customer Portal

.NOTES
  Kode layanan: A = Bank A (4000), GA = Gateway Bank A (4100),
                B = Bank B (5000), CP = Customer Portal (3002).
  Jendela tetap terbuka setelah proses berhenti (-NoExit), sehingga log
  error tetap terbaca dan layanan bisa dijalankan ulang dengan panah atas + Enter.
#>
param(
  [Parameter(Mandatory = $true)][string]$Root,
  [string[]]$Only = @('A', 'GA', 'B', 'CP')
)

$services = [ordered]@{
  'A'  = @{ Dir = 'TA-Bank-A-Portal-BE-main';   Entry = 'index.js';          Title = 'Bank A :4000';         Port = 4000 }
  'GA' = @{ Dir = 'TA-Bank-A-Portal-BE-main';   Entry = 'gateaway\index.js'; Title = 'Gateway Bank A :4100'; Port = 4100 }
  'B'  = @{ Dir = 'TA-Bank-B-Portal-BE-main';   Entry = 'index.js';          Title = 'Bank B :5000';         Port = 5000 }
  'CP' = @{ Dir = 'TA-Customer-Portal-BE-main'; Entry = 'index.js';          Title = 'Customer Portal :3002'; Port = 3002 }
}

foreach ($code in $services.Keys) {
  if ($Only -notcontains $code) { continue }
  $s = $services[$code]
  $dir = Join-Path $Root $s.Dir

  $busy = Get-NetTCPConnection -LocalPort $s.Port -State Listen -ErrorAction SilentlyContinue
  if ($busy) { Write-Warning "$($s.Title): port $($s.Port) sudah dipakai, dilewati. Hentikan dulu dengan stop-port.ps1."; continue }

  # KEY_MODE dihapus dari lingkungan jendela baru supaya nilai di .env yang dipakai
  $cmd = "Remove-Item Env:KEY_MODE -ErrorAction SilentlyContinue; " +
         "`$host.UI.RawUI.WindowTitle = '$($s.Title)'; " +
         "Set-Location -LiteralPath '$dir'; " +
         "node $($s.Entry)"
  Start-Process powershell -ArgumentList @('-NoExit', '-Command', $cmd) | Out-Null
  Write-Host ("{0} {1} dijalankan" -f (Get-Date -Format 'HH:mm:ss.fff'), $s.Title)
}
