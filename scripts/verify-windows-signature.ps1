param([Parameter(Mandatory)][string]$ReleaseDirectory)
$ErrorActionPreference = 'Stop'
$identity = Get-Content -LiteralPath (Join-Path $PSScriptRoot '../desktop/windows-installer.json') -Raw | ConvertFrom-Json

function Assert-ReleaseSignature([string]$File, [string]$Label) {
  $signature = Get-AuthenticodeSignature -LiteralPath $File
  if ($signature.Status -ne 'Valid' -or !$signature.TimeStamperCertificate) {
    throw "Expected a valid timestamped signature for $Label, got $($signature.Status)"
  }
  $publisher = $signature.SignerCertificate.GetNameInfo('SimpleName', $false)
  if ($publisher -ne $identity.publisher) { throw "Unexpected signing identity for $Label - $publisher" }
  Write-Output "Verified $Label - $publisher ($($signature.SignerCertificate.Thumbprint))"
}

$files = Get-ChildItem -LiteralPath $ReleaseDirectory -Recurse -File
$setup = @($files | Where-Object Name -Like '*-Setup.exe')
$zip = @($files | Where-Object Extension -EQ '.zip')
if ($setup.Count -ne 1 -or $zip.Count -ne 1) { throw 'Expected one Windows installer and one portable ZIP.' }
$parts = @($env:RELEASE_TAG, $env:SOURCE_RUN, (Get-FileHash $setup[0].FullName).Hash.ToLowerInvariant(),
  (Get-FileHash $zip[0].FullName).Hash.ToLowerInvariant())
$digest = [Security.Cryptography.SHA256]::HashData([Text.Encoding]::UTF8.GetBytes($parts -join ':'))
if ([Convert]::ToHexString($digest) -ne $env:WINDOWS_DIGEST) { throw 'Windows package approval mismatch' }
Assert-ReleaseSignature $setup[0].FullName $setup[0].Name

# Read only the application binaries and manifest. Never run downloaded artifacts.
Add-Type -AssemblyName System.IO.Compression.FileSystem
$archive = [IO.Compression.ZipFile]::OpenRead($zip[0].FullName)
$temp = Join-Path ([IO.Path]::GetTempPath()) ([guid]::NewGuid().ToString() + '.exe')
try {
  $manifest = 'resources/runtime-bundle.json'
  foreach ($name in @("$($identity.executableName).exe", "resources/$($identity.portalExecutable)", "resources/$($identity.fileOperationsHelper)", "resources/$($identity.desktopHelper)", "resources/being-skydive/being-skydive.exe", $manifest)) {
    $entries = @($archive.Entries | Where-Object { $_.FullName.Replace('\', '/') -eq $name })
    if ($entries.Count -ne 1) { throw "Expected one $name in the Windows ZIP." }
    if ($name -eq $manifest) {
      [IO.Compression.ZipFileExtensions]::ExtractToFile($entries[0], (Join-Path $ReleaseDirectory (Split-Path $manifest -Leaf)))
      continue
    }
    [IO.Compression.ZipFileExtensions]::ExtractToFile($entries[0], $temp)
    Assert-ReleaseSignature $temp $name
    Remove-Item -LiteralPath $temp
  }
} finally {
  $archive.Dispose()
  if (Test-Path -LiteralPath $temp) { Remove-Item -LiteralPath $temp }
}
