import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, statSync, renameSync, rmSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export default function prepareWindowsFileOps() {
  if (process.platform !== 'win32') return;
  const installer = JSON.parse(readFileSync(new URL('../desktop/windows-installer.json', import.meta.url), 'utf8'));
  compile('windows-file-ops.cs', installer.fileOperationsHelper, ['System.Web.Extensions']);
  compile('windows-desktop.cs', installer.desktopHelper, ['System.Web.Extensions', 'System.Drawing', 'System.Windows.Forms', 'WindowsBase', 'UIAutomationClient', 'UIAutomationTypes']);
}

function compile(file, name, references) {
  const source = fileURLToPath(new URL('../desktop/main/portal/' + file, import.meta.url));
  const output = path.join(fileURLToPath(new URL('../resources/', import.meta.url)), name);
  if (statSync(output, { throwIfNoEntry: false })?.mtimeMs >= statSync(source).mtimeMs) return;
  mkdirSync(path.dirname(output), { recursive: true });
  const temporary = output + '.' + randomUUID() + '.exe';
  try {
    const powershell = path.join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe');
    execFileSync(powershell, ['-NoProfile', '-NonInteractive', '-Command',
      "$ErrorActionPreference='Stop'; $refs=$env:PORTAL_REFS.Split(',') | ForEach-Object { Add-Type -AssemblyName $_; [Reflection.Assembly]::LoadWithPartialName($_).Location }; Add-Type -Path $env:PORTAL_FILE_OPS_SOURCE -ReferencedAssemblies $refs -OutputType ConsoleApplication -OutputAssembly $env:PORTAL_FILE_OPS_OUTPUT"],
    { windowsHide: true, stdio: 'inherit', env: { ...process.env, PORTAL_REFS: references.join(','), PORTAL_FILE_OPS_SOURCE: source, PORTAL_FILE_OPS_OUTPUT: temporary } });
    renameSync(temporary, output);
  } finally { rmSync(temporary, { force: true }); }
}
