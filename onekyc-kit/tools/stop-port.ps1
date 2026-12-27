<#
.SYNOPSIS
  Menghentikan proses yang mendengarkan pada port tertentu dan mencetak
  stempel waktunya (dipakai untuk uji availability).

.EXAMPLE
  & "$KIT\tools\stop-port.ps1" -Port 3002                    # matikan Customer Portal
  & "$KIT\tools\stop-port.ps1" -Port 4000,4100,5000,3002     # matikan semua layanan
#>
param([Parameter(Mandatory = $true)][int[]]$Port)

foreach ($p in $Port) {
  $conns = Get-NetTCPConnection -LocalPort $p -State Listen -ErrorAction SilentlyContinue
  $stamp = Get-Date -Format 'yyyy-MM-dd HH:mm:ss.fff'
  if (-not $conns) { Write-Host "$stamp port $p : tidak ada proses"; continue }
  $pids = $conns | Select-Object -ExpandProperty OwningProcess -Unique
  foreach ($id in $pids) { Stop-Process -Id $id -Force -ErrorAction SilentlyContinue }
  Write-Host "$stamp port $p : dihentikan (PID $($pids -join ', '))"
}
