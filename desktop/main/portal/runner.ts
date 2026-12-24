import path from 'node:path';
import { writeFileAtomically } from '../platform/file-operations';
import type { Settings } from '../../shared/types';
import { windowsEnvironment } from '../platform/windows';
import { macRuntimeActivation, portalBinaryName, sh } from './executable';
import { portalArguments } from './config';
import { ps, windowsModulePath } from './command';
import { windowsLogCopy } from './windows-log-copy';
import { runtimeOverrides } from '../platform/runtime-environment';
import { portalSearchPath } from './task-runtime';

const xml = (value: string) =>
  value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;');
export function launchAgent(label: string, root: string): string {
  return `<?xml version="1.0" encoding="UTF-8"?><!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd"><plist version="1.0"><dict>
<key>Label</key><string>${xml(label)}</string><key>ProgramArguments</key><array><string>/bin/sh</string><string>${xml(path.join(root, 'run.sh'))}</string></array>
<key>RunAtLoad</key><true/><key>KeepAlive</key><dict><key>PathState</key><dict><key>${xml(path.join(root, '.portal-start-failure'))}</key><false/></dict></dict><key>ThrottleInterval</key><integer>5</integer><key>ExitTimeOut</key><integer>15</integer><key>AbandonProcessGroup</key><false/><key>Umask</key><integer>63</integer>
<key>StandardOutPath</key><string>${xml(path.join(root, 'supervisor.log'))}</string><key>StandardErrorPath</key><string>${xml(path.join(root, 'supervisor.err.log'))}</string>
</dict></plist>`;
}
export const macConnectionExport = (root: string) =>
  `export PORTAL_CONNECT_LINK="$(cat ${sh(path.join(root, 'connection.url'))})"`;
function environmentEntries(environment: Record<string, string>) {
  const entries: [string, string | undefined][] = Object.entries(environment).filter(
    ([key, value]) =>
      /^[A-Za-z_][A-Za-z0-9_]*$/.test(key) && typeof value === 'string' && !value.includes('\0'),
  );
  if (environment.HEART_PORTAL_RUNTIME_DIR) entries.push(...Object.entries(runtimeOverrides));
  return entries;
}
export function unixRunner(
  root: string,
  config: string,
  settings: Settings,
  binary: string,
  environment: Record<string, string> = {},
): string {
  const searchPath = portalSearchPath(
    environment.HEART_PORTAL_RUNTIME_DIR,
    settings.portalEnvironmentPath ||
      environment.PATH ||
      process.env.PATH ||
      '/usr/local/bin:/usr/bin:/bin',
    'darwin',
  );
  // Keep exec so launchd's PID remains the engine PID. Persist the attempt count
  // across launchd retries. The failure marker stops KeepAlive recovery while
  // normal exits (including the native portal_restart tool) still restart.
  return (
    `#!/bin/sh\nset -eu\numask 077
failure=${sh(path.join(root, '.portal-start-failure'))}
attempt=${sh(path.join(root, '.portal-start-attempt'))}
if [ -s "$failure" ]; then exit 0; fi
previous=0; crashes=0
if [ -f "$attempt" ]; then read -r previous crashes < "$attempt" || true; fi
case "$previous:$crashes" in *[!0-9:]*) previous=0; crashes=0;; esac
now=$(/bin/date +%s)
if [ "$previous" -gt 0 ] && /usr/bin/grep -Eq 'another (legacy )?Portal instance is already running' ${sh(path.join(root, 'portal.err.log'))} 2>/dev/null; then
  printf '%s' conflict > "$failure"; exit 0
fi
if [ "$((now - previous))" -ge 60 ]; then crashes=0; fi
if [ "$crashes" -ge 6 ]; then printf '%s' crash-limit > "$failure"; exit 0; fi
printf '%s %s\\n' "$now" "$((crashes + 1))" > "$attempt"
${environmentEntries(environment)
  .map(([key, value]) => (value === undefined ? `unset ${key}\n` : `export ${key}=${sh(value)}\n`))
  .join(
    '',
  )}cd ${sh(settings.workspace)}\nexport PATH=/usr/bin:/bin\n${macConnectionExport(root)}\nexport HEART_PORTAL_LOG_FILE=${sh(path.join(root, 'portal.log'))}\nexport HEART_PORTAL_SUPERVISED=1 HEART_PORTAL_CLIENT_MANAGED=1 RUST_LOG=info NO_COLOR=1\n` +
    `export HEART_PORTAL_STATUS_FILE=${sh(path.join(root, '.portal-connection-status.json'))}\nexport HEART_PORTAL_STATUS_NONCE="$(/usr/bin/uuidgen)"\nprintf '%s' "$HEART_PORTAL_STATUS_NONCE" >${sh(path.join(root, '.portal-status-nonce'))}\n` +
    `printf '%s' "$HEART_PORTAL_STATUS_NONCE" >${sh(path.join(root, '.portal-launch-nonce'))}\n` +
    `export HEART_PORTAL_READY_FILE=${sh(path.join(root, '.portal-ready.json'))}\nexport HEART_PORTAL_READY_NONCE="$HEART_PORTAL_STATUS_NONCE"\n` +
    `for log in ${sh(path.join(root, 'portal.log'))} ${sh(path.join(root, 'portal.err.log'))}; do [ ! -f "$log" ] || mv -f "$log" "$log.previous"; done\n` +
    macRuntimeActivation(path.join(root, portalBinaryName('darwin')), binary) +
    `export PATH=${sh(searchPath)}\n` +
    `exec ${sh(binary)} ${portalArguments(config, settings).map(sh).join(' ')} >${sh(path.join(root, 'portal.log'))} 2>${sh(path.join(root, 'portal.err.log'))}\n`
  );
}
// The Windows supervisor survives engine crashes. Re-read the command switch
// for each launch, without accepting arbitrary arguments from a writable file.
export const writeCommandSwitch = (root: string, enabled: boolean) =>
  writeFileAtomically(path.join(root, commandSwitch), String(enabled));
const commandSwitch = 'exec-enabled';

export function windowsRunner(
  root: string,
  config: string,
  settings: Settings,
  environment: Record<string, string> = {},
): string {
  const args = (allowExec: boolean) =>
    ps(
      portalArguments(config, { ...settings, allowExec })
        .map(windowsArgument)
        .join(' '),
    );
  const inherited = windowsEnvironment(
    process.env,
    environment,
    ...(settings.portalEnvironmentPath ? [{ PATH: settings.portalEnvironmentPath }] : []),
  );
  const searchPath = portalSearchPath(
    environment.HEART_PORTAL_RUNTIME_DIR,
    inherited.PATH!,
    'win32',
  );
  // The scheduled task owns this process tree; it has no client/Electron dependency.
  return (
    `$ErrorActionPreference = 'Stop'\n$root = ${ps(root)}\n` +
    `function Write-PortalSupervisorLog([string]$message, [bool]$isError = $false) {
  $name = if ($isError) { 'supervisor.err.log' } else { 'supervisor.log' }
  $file = Join-Path $root $name
  if ((Test-Path -LiteralPath $file) -and (Get-Item -LiteralPath $file).Length -ge 524288) {
    Move-Item -LiteralPath $file -Destination ($file + '.previous') -Force
  }
  [IO.File]::AppendAllText($file, ([DateTime]::UtcNow.ToString('o') + ' ' + $message + [Environment]::NewLine), [Text.UTF8Encoding]::new($false))
}
$stage = 'initialize'
try {
Write-PortalSupervisorLog ('supervisor-start pid=' + $PID)
$failure = Join-Path $root '.portal-start-failure'
if (Test-Path -LiteralPath $failure) {
  Write-PortalSupervisorLog 'recovery-paused: use Start Portal to reset the failure marker'
  exit 0
}
${environmentEntries(environment)
  .map(([key, value]) => `$env:${key}=${value === undefined ? '$null' : ps(value)}\n`)
  .join('')}${windowsModulePath}$stage = 'decrypt-credential'
$env:PORTAL_CONNECT_LINK = [System.Net.NetworkCredential]::new('', (Get-Content -LiteralPath (Join-Path $root 'connection.dpapi') -Raw | ConvertTo-SecureString)).Password
$PID | Set-Content -LiteralPath (Join-Path $root 'supervisor.pid')
$env:HEART_PORTAL_SUPERVISED = '1'
$env:HEART_PORTAL_CLIENT_MANAGED = '1'
$env:RUST_LOG = 'info'
$env:NO_COLOR = '1'
$env:PATH = ${ps(searchPath)}
$stage = 'working-directory'
Set-Location -LiteralPath ${ps(settings.workspace)}
${windowsLogCopy}
$crashes = 0
while ($true) {
  $child = $null
  $outCopy = $null; $errCopy = $null
  $exitCode = $null
  $started = [DateTime]::UtcNow
  try {
    $stage = 'prepare-engine'
    $env:HEART_PORTAL_STATUS_FILE = Join-Path $root '.portal-connection-status.json'
    $env:HEART_PORTAL_STATUS_NONCE = [Guid]::NewGuid().ToString()
    [IO.File]::WriteAllText((Join-Path $root '.portal-status-nonce'), $env:HEART_PORTAL_STATUS_NONCE)
    $env:HEART_PORTAL_READY_FILE = Join-Path $root '.portal-ready.json'
    $env:HEART_PORTAL_READY_NONCE = $env:HEART_PORTAL_STATUS_NONCE
    $stage = 'clear-previous-readiness'
    [IO.File]::Delete($env:HEART_PORTAL_READY_FILE)
    $stage = 'prepare-engine'
    $si = New-Object System.Diagnostics.ProcessStartInfo
    $si.FileName = Join-Path $root 'heart-portal.exe'
    $si.Arguments = ${args(false)}
    $switchFile = Join-Path $root ${ps(commandSwitch)}
    if ([IO.File]::Exists($switchFile) -and [IO.File]::ReadAllText($switchFile) -ceq 'true') {
      $si.Arguments = ${args(true)}
    }
    $si.WorkingDirectory = ${ps(settings.workspace)}
    $si.UseShellExecute = $false
    $si.CreateNoWindow = $true
    $si.RedirectStandardOutput = $true
    $si.RedirectStandardError = $true
    foreach ($name in @('portal.log', 'portal.err.log')) {
      $file = Join-Path $root $name
      if (Test-Path -LiteralPath $file) { Move-Item -LiteralPath $file -Destination ($file + '.previous') -Force }
    }
    $stage = 'launch-engine'
    $child = [System.Diagnostics.Process]::Start($si)
    Write-PortalSupervisorLog ('engine-start pid=' + $child.Id + ' attempt=' + ($crashes + 1))
    $child.Id | Set-Content -LiteralPath (Join-Path $root 'pid')
    $outCopy = [PortalLogCopy]::Copy($child.StandardOutput.BaseStream, (Join-Path $root 'portal.log'), 10485760)
    $errCopy = [PortalLogCopy]::Copy($child.StandardError.BaseStream, (Join-Path $root 'portal.err.log'), 10485760)
    $stage = 'wait-engine'
    while (-not $child.WaitForExit(1000)) {
      # A failed log writer no longer drains its pipe. Do not let the engine
      # block forever on stdout/stderr while the supervisor waits for exit.
      if ($outCopy.IsFaulted) { $outCopy.GetAwaiter().GetResult() }
      if ($errCopy.IsFaulted) { $errCopy.GetAwaiter().GetResult() }
    }
    $exitCode = $child.ExitCode
    Write-PortalSupervisorLog ('engine-exit pid=' + $child.Id + ' code=' + $exitCode + ' runtime_ms=' + [int64]([DateTime]::UtcNow - $started).TotalMilliseconds)
    if (-not $outCopy.Wait(1000)) { $child.StandardOutput.Close() }
    if (-not $errCopy.Wait(1000)) { $child.StandardError.Close() }
  } catch { Write-PortalSupervisorLog ('stage=' + $stage + ' error=' + $_.Exception.Message) $true }
  finally {
    if ($child) {
      if (-not $child.HasExited) { $child.Kill(); [void]$child.WaitForExit(1000) }
      $child.StandardOutput.Close(); $child.StandardError.Close()
      # Release log handles before the next attempt rotates the same files.
      foreach ($copy in @($outCopy, $errCopy)) {
        if ($copy) { try { [void]$copy.Wait(1000) } catch {} }
      }
      $child.Dispose()
    }
  }
  if (([DateTime]::UtcNow - $started).TotalSeconds -ge 60) { $crashes = 0 }
  $crashes++
  if ($exitCode -eq 73 -or (Select-String -LiteralPath (Join-Path $root 'portal.err.log') -Pattern 'another (legacy )?Portal instance is already running' -Quiet -ErrorAction SilentlyContinue)) {
    Write-PortalSupervisorLog 'recovery-stopped reason=conflict'
    [IO.File]::WriteAllText($failure, 'conflict'); break
  }
  if ($crashes -ge 6) {
    Write-PortalSupervisorLog 'recovery-stopped reason=crash-limit attempts=6'
    [IO.File]::WriteAllText($failure, 'crash-limit'); break
  }
  Write-PortalSupervisorLog ('engine-retry delay_seconds=5 failures=' + $crashes)
  Start-Sleep -Seconds 5
}
} catch {
  try { Write-PortalSupervisorLog ('supervisor-fatal stage=' + $stage + ' error=' + $_.Exception.Message) $true }
  catch { [Console]::Error.WriteLine($_.Exception.Message) }
  exit 1
}
exit 0
`
  );
}
export function windowsArgument(value: string) {
  return '"' + value.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\+)$/, '$1$1') + '"';
}
