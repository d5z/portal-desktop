param([Parameter(Mandatory=$true)][string]$Executable, [Parameter(Mandatory=$true)][string]$Version)
$ErrorActionPreference = 'Stop'
$env:PSModulePath = "$env:SystemRoot\System32\WindowsPowerShell\v1.0\Modules"
try {
  # The previous installation can still be running under its original filename.
  $directory = Split-Path -Parent $Executable
  $legacy = Join-Path $directory 'portal-desktop.exe'
  $beingdive = Join-Path $directory 'resources\beingdive\beingdive.exe'
  $skydive = Join-Path $directory 'resources\being-skydive\being-skydive.exe'
  $filter = "Name='Being.exe' OR Name='portal-desktop.exe'"
  $running = @(Get-CimInstance Win32_Process -Filter $filter | Where-Object {
    $_.ExecutablePath -in @($Executable, $legacy) -and $_.CommandLine -notmatch '--type='
  })
  if ($running.Count -gt 0) {
    # Older clients only recognize a numeric --prepare-installer argument.
    $base = $Version.Split('-')[0]
    $null = Start-Process -FilePath $running[0].ExecutablePath -ArgumentList "--prepare-installer=$base", "--installer-release=$Version" -WindowStyle Hidden -PassThru
  }
  $deadline = (Get-Date).AddSeconds(120)
  do {
    # The floating bar releases its files after its parent exits.
    $remaining = @(Get-CimInstance Win32_Process -Filter "$filter OR Name='beingdive.exe' OR Name='being-skydive.exe'" | Where-Object {
      $_.ExecutablePath -in @($Executable, $legacy, $beingdive, $skydive)
    })
    if ($remaining.Count -eq 0) { exit 0 }
    Start-Sleep -Milliseconds 250
  } while ((Get-Date) -lt $deadline)
  throw 'The previous client did not finish shutting down.'
} catch { [Console]::Error.WriteLine($_); exit 1 }
