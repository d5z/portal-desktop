import path from 'node:path';
import { ps } from './command';
import { windowsArgument } from './runner';
import { windowsSandboxCancellation } from './windows';
import type { Service } from './service-record';

export function windowsServiceStatus(service: Service) {
  return `$t=Find-PortalTask ${ps(service.label)};
$childRunning=$false; $portalId=0; $pidFile=${ps(path.join(service.root, 'pid'))};
if ([string]$t.State -eq 'Running' -and (Test-Path -LiteralPath $pidFile)) {
  if ([int]::TryParse((Get-Content -LiteralPath $pidFile -Raw).Trim(), [ref]$portalId)) {
    $p=Get-Process -Id $portalId -ErrorAction SilentlyContinue;
    $childRunning=($null -ne $p -and $p.Path -eq ${ps(path.join(service.root, 'heart-portal.exe'))});
  }
}
@{ loaded=($null -ne $t); enabled=[bool]$t.Settings.Enabled; running=$childRunning; pid=$portalId } | ConvertTo-Json -Compress`;
}

export function windowsServiceRegistration(service: Service, launcher: string) {
  const args = '-File ' + windowsArgument(path.join(service.root, 'run.ps1'));
  return `$user=[System.Security.Principal.WindowsIdentity]::GetCurrent().Name;
$a=New-ScheduledTaskAction -Execute ${ps(launcher)} -Argument ${ps(args)};
${service.login === false ? '' : '$t=New-ScheduledTaskTrigger -AtLogOn -User $user;'}
$p=New-ScheduledTaskPrincipal -UserId $user -LogonType Interactive -RunLevel Limited;
$s=New-ScheduledTaskSettingsSet -RestartCount 5 -RestartInterval (New-TimeSpan -Minutes 1) -ExecutionTimeLimit ([TimeSpan]::Zero) -MultipleInstances IgnoreNew -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable;
Register-ScheduledTask -TaskName ${ps(service.label)} -Action $a ${service.login === false ? '' : '-Trigger $t'} -Principal $p -Settings $s -Force | Out-Null`;
}

export function windowsServiceShutdown(service: Service) {
  return `${windowsSandboxCancellation}
$deadline=[DateTime]::UtcNow.AddSeconds(15);
$task=Find-PortalTask ${ps(service.label)};
if ($task) { Disable-ScheduledTask -TaskName ${ps(service.label)} | Out-Null; }
# A PID file is only a hint: Windows may already have reused that PID.
# Discover this installation's runners even if the hint is missing or stale.
$runner=${ps(path.join(service.root, 'run.ps1'))};
$supervisorFile=${ps(path.join(service.root, 'supervisor.pid'))};
$runnerPattern='(?i)(?:^|\\s)-File\\s+(?:"' + [regex]::Escape($runner) + '"|' + [regex]::Escape($runner) + ')(?:\\s|$)';
function Test-PortalRunner($item) {
  return $item -and $item.Name -ieq 'powershell.exe' -and $item.CommandLine -match $runnerPattern
}
function Test-SamePortalProcess($item, $expected) {
  return $item -and $item.CreationDate -eq $expected.CreationDate -and $item.ExecutablePath -eq $expected.ExecutablePath -and $item.CommandLine -eq $expected.CommandLine
}
$engine=${ps(path.join(service.root, 'heart-portal.exe'))};
$children=@(Get-CimInstance Win32_Process -Filter "Name='heart-portal.exe'" | Where-Object { $_.ExecutablePath -eq $engine });
$supervisors=@(Get-CimInstance Win32_Process -Filter "Name='powershell.exe'" | Where-Object { Test-PortalRunner $_ });
Stop-PortalSandboxTasks @($supervisors + $children) $deadline;
# Stop-ScheduledTask may terminate the tree too, so it must follow ACL cleanup.
if ($task) { Stop-ScheduledTask -TaskName ${ps(service.label)}; }
foreach ($supervisor in $supervisors) {
  $supervisorId=$supervisor.ProcessId;
  $current=Get-CimInstance Win32_Process -Filter "ProcessId=$supervisorId";
  if (-not (Test-SamePortalProcess $current $supervisor)) { continue }
  & taskkill.exe /PID $supervisorId /T /F | Out-Null;
  do {
    $remaining=Get-CimInstance Win32_Process -Filter "ProcessId=$supervisorId";
    if (-not (Test-SamePortalProcess $remaining $supervisor)) { break }
    if ([DateTime]::UtcNow -ge $deadline) { throw 'Portal supervisor is still running' }
    Start-Sleep -Milliseconds 200;
  } while ($true)
}
if (@(Get-CimInstance Win32_Process -Filter "Name='powershell.exe'" | Where-Object { Test-PortalRunner $_ }).Count) { throw 'Portal supervisor is still running' }
# The runner may have started the engine before its PID file was written.
# Select only this installation's executable, never a global process name kill.
$children=@(Get-CimInstance Win32_Process -Filter "Name='heart-portal.exe'" | Where-Object { $_.ExecutablePath -eq $engine });
foreach ($child in $children) {
  $portalId=$child.ProcessId;
  $current=Get-CimInstance Win32_Process -Filter "ProcessId=$portalId";
  if (-not (Test-SamePortalProcess $current $child)) { continue }
  & taskkill.exe /PID $portalId /T /F | Out-Null;
  if ($LASTEXITCODE -ne 0 -and (Get-Process -Id $portalId -ErrorAction SilentlyContinue)) { throw 'Portal process tree did not stop' }
  $remaining=[Math]::Max(1,[int][Math]::Ceiling(($deadline-[DateTime]::UtcNow).TotalSeconds));
  Wait-Process -Id $portalId -Timeout $remaining -ErrorAction SilentlyContinue;
  if (Get-Process -Id $portalId -ErrorAction SilentlyContinue) { throw 'Portal is still running' }
}
if (@(Get-CimInstance Win32_Process -Filter "Name='heart-portal.exe'" | Where-Object { $_.ExecutablePath -eq $engine }).Count) { throw 'Old Portal is still running' }
while (($task=Find-PortalTask ${ps(service.label)}) -and $task.State -eq 'Running') {
  if ([DateTime]::UtcNow -ge $deadline) { throw 'Portal supervisor task is still running' }
  Start-Sleep -Milliseconds 200;
}
# Missing PID metadata is normal after OS cleanup. SilentlyContinue still
# leaves $? false, which makes powershell -EncodedCommand exit with code 1.
if (Test-Path -LiteralPath $supervisorFile -ErrorAction Stop) {
  Remove-Item -LiteralPath $supervisorFile -Force -ErrorAction Stop;
}`;
}
