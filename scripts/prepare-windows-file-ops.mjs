import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, statSync, renameSync, rmSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export default function prepareWindowsFileOps() {
  if (process.platform !== 'win32') return;
  const source = fileURLToPath(new URL('../desktop/main/portal/windows-file-ops.cs', import.meta.url));
  const installer = JSON.parse(readFileSync(new URL('../desktop/windows-installer.json', import.meta.url), 'utf8'));
  const output = path.join(fileURLToPath(new URL('../resources/', import.meta.url)), installer.fileOperationsHelper);
  if (statSync(output, { throwIfNoEntry: false })?.mtimeMs >= statSync(source).mtimeMs) return;
  mkdirSync(path.dirname(output), { recursive: true });
  const temporary = output + '.' + randomUUID() + '.exe';
  try {
    const powershell = path.join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe');
    execFileSync(powershell, ['-NoProfile', '-NonInteractive', '-Command',
      "$ErrorActionPreference='Stop'; Add-Type -Path $env:PORTAL_FILE_OPS_SOURCE -ReferencedAssemblies System.Web.Extensions -OutputType ConsoleApplication -OutputAssembly $env:PORTAL_FILE_OPS_OUTPUT"],
    { windowsHide: true, stdio: 'inherit', env: { ...process.env, PORTAL_FILE_OPS_SOURCE: source, PORTAL_FILE_OPS_OUTPUT: temporary } });
    renameSync(temporary, output);
  } finally { rmSync(temporary, { force: true }); }
}
