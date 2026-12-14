import { spawn } from 'node:child_process';
import { windowsEnvironment, windowsExecutable } from '../platform/windows';

// Shared by foreground shutdown and service unload. OpenExisting never creates
// an event or grants access; only live descendants of the verified roots qualify.
export const windowsSandboxCancellation = String.raw`
function Stop-PortalSandboxTasks($roots, [DateTime]$stopDeadline) {
  if (-not $roots.Count) { return }
  $all=@(Get-CimInstance Win32_Process);
  $tree=@{}; $queue=[Collections.Generic.Queue[object]]::new();
  foreach ($root in $roots) {
    $current=$all | Where-Object { $_.ProcessId -eq $root.ProcessId -and $_.CreationDate -eq $root.CreationDate -and $_.ExecutablePath -eq $root.ExecutablePath -and $_.CommandLine -eq $root.CommandLine };
    if ($current) { $tree[[int]$current.ProcessId]=$current; $queue.Enqueue($current) }
  }
  while ($queue.Count) {
    $parent=$queue.Dequeue();
    foreach ($item in $all | Where-Object { $_.ParentProcessId -eq $parent.ProcessId -and $_.CreationDate -ge $parent.CreationDate }) {
      if (-not $tree.ContainsKey([int]$item.ProcessId)) { $tree[[int]$item.ProcessId]=$item; $queue.Enqueue($item) }
    }
  }
  $waiting=[Collections.Generic.List[Diagnostics.Process]]::new();
  try {
    foreach ($item in $tree.Values) {
      $process=$null; $event=$null;
      try {
        $process=[Diagnostics.Process]::GetProcessById($item.ProcessId);
        $null=$process.Handle;
        $current=Get-CimInstance Win32_Process -Filter ('ProcessId=' + $item.ProcessId);
        if (-not $current -or $current.CreationDate -ne $item.CreationDate -or $current.ExecutablePath -ne $item.ExecutablePath -or $current.CommandLine -ne $item.CommandLine) { continue }
        $event=[Threading.EventWaitHandle]::OpenExisting(('Local\Town.Portal.SandboxCancel.' + $item.ProcessId));
        if ($event.Set()) { $waiting.Add($process); $process=$null }
      } catch [Threading.WaitHandleCannotBeOpenedException] { }
        catch [ArgumentException] { }
        catch [InvalidOperationException] { }
      finally { if ($event) { $event.Dispose() }; if ($process) { $process.Dispose() } }
    }
    $deadline=[DateTime]::UtcNow.AddSeconds(10);
    if ($stopDeadline -lt $deadline) { $deadline=$stopDeadline }
    while (@($waiting | Where-Object { -not $_.HasExited }).Count -and [DateTime]::UtcNow -lt $deadline) { Start-Sleep -Milliseconds 50 }
  } finally { foreach ($process in $waiting) { $process.Dispose() } }
}
`;

/** Wait for the foreground engine's sandbox descendants to revoke their ACLs. */
export function signalWindowsSandboxCancel(
  pid: number,
  platform = process.platform,
): Promise<boolean> {
  if (platform !== 'win32') return Promise.resolve(false);
  const script = `$env:PSModulePath="$PSHOME\\Modules"; $ErrorActionPreference='Stop'; ${windowsSandboxCancellation}
    $roots=@(Get-CimInstance Win32_Process -Filter 'ProcessId=${pid}' | Where-Object ParentProcessId -eq ${process.pid});
    Stop-PortalSandboxTasks $roots ([DateTime]::UtcNow.AddSeconds(10)); exit 0`;
  const encoded = Buffer.from(script, 'utf16le').toString('base64');
  return new Promise((resolve) => {
    const child = spawn(
      windowsExecutable('powershell'),
      ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded],
      {
        windowsHide: true,
        stdio: ['ignore', 'ignore', 'ignore'],
        env: windowsEnvironment(process.env),
      },
    );
    const timer = setTimeout(() => {
      child.kill();
      resolve(false);
    }, 14_000);
    child.once('error', () => {
      clearTimeout(timer);
      resolve(false);
    });
    child.once('close', (code) => {
      clearTimeout(timer);
      resolve(code === 0);
    });
  });
}
