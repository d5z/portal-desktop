import { t } from '../locales/portal';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { redact } from '../chat/connection';
import { managedRuntimeEnvironment } from '../platform/runtime-environment';
import { windowsEnvironment, windowsExecutable } from '../platform/windows';

// No shell interpolation or credentials in command arguments. Windows DPAPI input uses stdin.
export type Command = (
  file: string,
  args: string[],
  input?: string,
  timeoutMs?: number,
) => Promise<string>;
export const command: Command = (file, args, input, timeoutMs = 30_000) =>
  new Promise((resolve, reject) => {
    // An independent macOS Portal also launches Python for status and stop.
    const env = managedRuntimeEnvironment(process.env);
    const child = spawn(process.platform === 'win32' ? windowsExecutable(file) : file, args, {
      windowsHide: true,
      shell: false,
      stdio: ['pipe', 'pipe', 'pipe'],
      env: process.platform === 'win32' ? windowsEnvironment(env) : env,
    });
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error(t('commandTimeout', { program: path.basename(file) })));
    }, timeoutMs);
    child.stdout.on('data', (data) => {
      stdout = (stdout + data).slice(-256_000);
    });
    child.stderr.on('data', (data) => {
      stderr = (stderr + data).slice(-8000);
    });
    child.on('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      code === 0
        ? resolve(stdout)
        : reject(
            Object.assign(new Error(`${path.basename(file)} (${code}): ${redact(stderr)}`), {
              path: child.spawnfile,
              exitCode: code,
            }),
          );
    });
    child.stdin.on('error', () => {});
    child.stdin.end(input);
  });
export const ps = (value: string) => `'${value.replaceAll("'", "''")}'`;
// A Node/Electron parent launched by pwsh inherits PS7 module paths. Native
// Windows PowerShell must load its own compatible management/security modules.
export const windowsModulePath = '$env:PSModulePath = "$PSHOME\\Modules"; ';
export function windowsPowerShellScript(script: string) {
  return (
    windowsModulePath +
    `$ProgressPreference='SilentlyContinue';
[Console]::OutputEncoding=[Text.UTF8Encoding]::new($false);
function Find-PortalTask([string]$name) {
  try { Get-ScheduledTask -TaskName $name -ErrorAction Stop }
  catch {
    # A saved runtime can outlive its task (uninstall, OS cleanup, migration).
    # Only absence is normal; permission and scheduler failures must surface.
    if ($_.FullyQualifiedErrorId -notlike 'CmdletizationQuery_NotFound*') { throw }
  }
}
try { $ErrorActionPreference='Stop'; ${script} }
catch {
  [Console]::Error.WriteLine($_.Exception.Message)
  [Console]::Error.WriteLine(('command={0} errorId={1} hresult=0x{2:X8}' -f $_.InvocationInfo.MyCommand.Name, $_.FullyQualifiedErrorId, $_.Exception.HResult))
  if ($null -ne $_.Exception.NativeErrorCode) { [Console]::Error.WriteLine(('nativeErrorCode={0}' -f $_.Exception.NativeErrorCode)) }
  if ($_.TargetObject -is [IO.FileSystemInfo]) { [Console]::Error.WriteLine(('path={0}' -f $_.TargetObject.FullName)) }
  elseif ($_.TargetObject -is [string] -and [IO.Path]::IsPathRooted($_.TargetObject)) { [Console]::Error.WriteLine(('path={0}' -f $_.TargetObject)) }
  exit 1
}
# A deliberately ignored missing PID file can leave $? false. Successful
# cleanup must not become an unexplained exit 1 under -EncodedCommand.
exit 0
`
  );
}
export async function portableCommand(
  binary: string,
  action: 'stop' | 'status' | 'start',
  platform = process.platform,
  run: Command = command,
) {
  if (platform !== 'win32') return run(binary, action === 'start' ? [] : [action]);
  const script = windowsPowerShellScript(
    `& ${ps(binary)} ${action === 'start' ? '' : action} | Write-Output; if ($LASTEXITCODE -ne 0) { exit $LASTEXITCODE }`,
  );
  return run('powershell.exe', [
    '-NoProfile',
    '-NonInteractive',
    '-ExecutionPolicy',
    'Bypass',
    '-EncodedCommand',
    Buffer.from(script, 'utf16le').toString('base64'),
  ]);
}
