import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import test from 'node:test';

const script = path.resolve('scripts/portal-computer/windows.ps1');
const shell = process.platform === 'win32'
  ? path.join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
  : process.env.PORTAL_TEST_PWSH;

test('Windows driver does not inject global keyboard or mouse input', () => {
  const source = readFileSync(script, 'utf8');
  assert.doesNotMatch(source, /\b(?:SendInput|keybd_event|mouse_event|SendKeys|SetCursorPos|CopyFromScreen|BitBlt|GetDC|GetDesktopWindow|Clipboard)\b/i);
  assert.match(source, /PrintWindow\(window, dc, 2\)/);
  assert.match(source, /GetAncestor\(target, 2\) != root/);
  assert.match(source, /GetWindowThreadProcessId\(target, out owner\)/);
  assert.doesNotMatch(source, /System\.Windows\.Automation\.TextPatternRangeEndpoint/);
  assert.match(source, /ClientSettings\.RegisterClientSideProviders/);
});

test('Windows PowerShell 5 parses the driver and serves NDJSON status requests', {
  skip: process.platform !== 'win32',
}, () => {
  const parse = [
    '$tokens = $null; $errors = $null;',
    '[System.Management.Automation.Language.Parser]::ParseFile($env:PORTAL_COMPUTER_TEST_SCRIPT, [ref]$tokens, [ref]$errors) | Out-Null;',
    'if ($errors.Count -gt 0) { $errors | Out-String | Write-Error; exit 1 }',
  ].join(' ');
  execFileSync(shell, ['-NoProfile', '-NonInteractive', '-Command', parse], {
    env: { ...process.env, PORTAL_COMPUTER_TEST_SCRIPT: script },
    timeout: 15000,
  });
  const requests = [
    { id: 1, operation: 'computer.status', input: {} },
    { id: 2, operation: 'computer.status', input: {} },
  ];
  const output = execFileSync(shell, ['-NoProfile', '-NonInteractive', '-File', script], {
    input: `${requests.map((request) => JSON.stringify(request)).join('\n')}\n`,
    encoding: 'utf8',
    timeout: 15000,
  });
  const replies = output.trim().split(/\r?\n/).map((line) => JSON.parse(line));
  assert.equal(replies.length, 2);
  for (let i = 0; i < requests.length; i++) {
    assert.equal(replies[i].id, requests[i].id);
    assert.equal(replies[i].result.platform, 'windows');
    assert.equal(replies[i].result.protocolVersion, 1);
    assert.equal(replies[i].result.supportsScreenshot, true);
    assert.deepEqual(replies[i].result.screenshotFormats, ['jpeg', 'png']);
    assert.equal(replies[i].result.supports.observation.subtree, true);
    assert.equal(replies[i].result.supports.input.globalKeys, false);
    assert.equal(replies[i].result.supports.actions.focus, true);
    assert.equal(Object.hasOwn(replies[i].result, 'screenshot'), false);
    assert.equal(typeof replies[i].result.available, 'boolean');
  }
});

test('Windows driver parses and paginates after searching complete values', {
  skip: !shell,
}, () => {
  const code = `
$ErrorActionPreference='Stop'
$tokens=$null; $errors=$null
$tree=[System.Management.Automation.Language.Parser]::ParseFile($env:PORTAL_COMPUTER_TEST_SCRIPT,[ref]$tokens,[ref]$errors)
if ($errors.Count) { throw ($errors | Out-String) }
$names=@('Fail','Assert-Text','Get-ScrollPages','Test-ObservationQuery','Get-ObservationPage','Set-ObservationTargets','Confirm-ControlValue')
foreach ($function in $tree.FindAll({param($node) $node -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $node.Name -in $names},$false)) { Invoke-Expression $function.Extent.Text }
$rows=@(1..300 | ForEach-Object { @{index=$_; search=('x'*170)+' searchable '+$_; row=@{index=$_;enabled=$true}} })
$late=Get-ObservationPage $rows 'searchable 299' 0 10
if ($late.rows.Count -ne 1 -or $late.rows[0].index -ne 299) { throw 'Search truncated the source before matching.' }
$page=Get-ObservationPage $rows 'srchbl' 200 25
if ($page.matchedCount -ne 300 -or $page.rows[0].index -ne 201 -or $page.rows[-1].index -ne 225 -or $page.nextOffset -ne 225 -or -not $page.truncated -or -not $page.allMatchesEnabled) { throw 'Filtered page boundaries are wrong.' }
$rows[299].row.enabled=$false
$disabled=Get-ObservationPage $rows 'srchbl' 200 25
if ($disabled.allMatchesEnabled) { throw 'A disabled match outside the page must prevent enabled readiness.' }
$empty=Get-ObservationPage $rows 'not-present-anywhere' 0 25
if ($empty.allMatchesEnabled -or $empty.matchedCount -ne 0) { throw 'An empty result cannot satisfy enabled readiness.' }
$emoji=[char]::ConvertFromUtf32(0x1f600)
Assert-Text ($emoji*32768)
$rejected=$false
try { Assert-Text (($emoji*32768)+'a') } catch { $rejected=$true }
if (-not $rejected) { throw 'Text limits must count Unicode scalars.' }
if ((Get-ScrollPages ([pscustomobject]@{pages=0.5})) -ne 0.5) { throw 'Fractional scrolling is unsupported.' }
$rejected=$false
try { Get-ScrollPages ([pscustomobject]@{pages=0}) } catch { $rejected=$true }
if (-not $rejected) { throw 'Zero-page scrolling must be refused.' }
$last=Get-ObservationPage $rows '' 295 25
if ($last.rows.Count -ne 5 -or $last.truncated -or $null -ne $last.nextOffset) { throw 'Last page must stop.' }
$chain = @(1..8 | ForEach-Object {
  $name = if ($_ -eq 7) { '' } else { [string]$_ + 'a'*100 }
  @{index=$_;search=[string]$_;saved=@{id=$_};row=[pscustomobject]@{index=$_;parent=($_-1);name=$name;enabled=($_ -ne 4)}}
})
$page = Get-ObservationPage $chain '8'
$state = @{elements=@{};roots=@{}}
Set-ObservationTargets $state $chain $page '8'
$ancestors = $page.rows[0].row.ancestors
if (($ancestors.index -join ',') -ne '2,3,4,5,6' -or $ancestors[0].name.Length -ne 80) { throw 'Search context was unbounded or unordered.' }
if ($state.elements.Count -ne 1 -or $state.elements[8].id -ne 8 -or $state.roots[4].id -ne 4 -or $state.roots[7].id -ne 7 -or $state.roots.ContainsKey(1)) { throw 'Subtree-only references were not isolated from actions.' }
if (-not (Confirm-ControlValue @{Current=@{Value=0.100000001}} 0.1)) { throw 'A rounded range value was rejected.' }
if (Confirm-ControlValue @{Current=@{Value='not saved'}} 'expected') { throw 'A failed write was verified.' }
Write-Output 'pagination passed'
`;
  const output = execFileSync(shell, ['-NoProfile', '-NonInteractive', '-Command', code], {
    env: { ...process.env, PORTAL_COMPUTER_TEST_SCRIPT: script }, encoding: 'utf8', timeout: 15000,
  });
  assert.match(output, /pagination passed/);
});

test('Windows resolves unique registered app names without accepting arguments or remote targets', {
  skip: process.platform !== 'win32',
}, () => {
  const code = String.raw`
$ErrorActionPreference='Stop'
$tokens=$null; $errors=$null
$tree=[System.Management.Automation.Language.Parser]::ParseFile($env:PORTAL_COMPUTER_TEST_SCRIPT,[ref]$tokens,[ref]$errors)
foreach ($function in $tree.FindAll({param($node) $node -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $node.Name -in 'Fail','Resolve-ShellApplication'},$false)) { Invoke-Expression $function.Extent.Text }
class AppEntry {
    [string] $Name
    [string] $Path
    [string] $Arguments
    [string] ExtendedProperty([string] $key) {
        if ($key -eq 'System.Link.TargetParsingPath') { return $this.Path }
        if ($key -eq 'System.Link.Arguments') { return $this.Arguments }
        throw 'Unexpected property'
    }
}
$name=[string][char]0x7F16+[char]0x8F91+[char]0x5668
$editor=[AppEntry]@{Name=$name;Path='D:\Apps\Writer\Writer.exe'}
$player=[AppEntry]@{Name='Audio Player';Path='C:\Players\Listen.exe'}
$items=@($editor,$player,$player,
    [AppEntry]@{Name='Import';Path=$player.Path;Arguments='--import'},
    [AppEntry]@{Name='Network';Path='\\server\share\Viewer.exe'},
    [AppEntry]@{Name='Script';Path='C:\Program Files\Utility\Run.cmd'})
foreach ($query in @($name,'writer')) {
    if ((Resolve-ShellApplication $query $items) -ne $editor.Path) { throw 'Localized application did not resolve' }
}
if ((Resolve-ShellApplication 'Audio Player' $items) -ne $player.Path) { throw 'Display name did not resolve' }
foreach ($query in 'Import','Network','Script','Audio','Unknown') {
    if (Resolve-ShellApplication $query $items) { throw 'Unexpected application match' }
}
$items += [AppEntry]@{Name='Other';Path='C:\Other\Writer.exe'}
try { Resolve-ShellApplication 'Writer' $items; throw 'Ambiguous application was accepted' }
catch { if (-not $_.Exception.Message.StartsWith('app_ambiguous|')) { throw } }
Write-Output 'lookup passed'
`;
  const output = execFileSync(shell, ['-NoProfile', '-NonInteractive', '-Command', code], {
    env: { ...process.env, PORTAL_COMPUTER_TEST_SCRIPT: script }, encoding: 'utf8', timeout: 15000,
  });
  assert.match(output, /lookup passed/);
});

test('Windows snapshot expiry, process handoff, elevation and modal ownership are enforced before input', {
  skip: !shell,
}, () => {
  const code = `
$ErrorActionPreference='Stop'
$tokens=$null; $errors=$null
$tree=[System.Management.Automation.Language.Parser]::ParseFile($env:PORTAL_COMPUTER_TEST_SCRIPT,[ref]$tokens,[ref]$errors)
if ($errors.Count) { throw ($errors | Out-String) }
$names=@('Fail','Consume-Observation','Save-Observation','Find-LaunchTarget','Get-LaunchResult','Open-RunningApp','Assert-InputAllowed','Assert-Window','Get-Windows','Assert-Foreground')
foreach ($function in $tree.FindAll({param($node) $node -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $node.Name -in $names},$false)) { Invoke-Expression $function.Extent.Text }
function Expect-Error($code, $run) {
  try { & $run; throw 'The operation unexpectedly succeeded' } catch {
    if (-not $_.Exception.Message.StartsWith($code+'|')) { throw }
  }
}
$script:observations=[ordered]@{}
Save-Observation @{id='a';pid=1;windowId=1}
Save-Observation @{id='b';pid=1;windowId=2}
Save-Observation @{id='c';pid=1;windowId=2}
Expect-Error target_changed { Consume-Observation 'b' }
if ((Consume-Observation 'a').id -ne 'a') { throw 'Reading another window invalidated the first one' }
Expect-Error target_changed { Consume-Observation 'a' }
$script:observations['c'].expires=[DateTime]::UtcNow.AddSeconds(-1)
Expect-Error target_changed { Consume-Observation 'c' }
1..33 | ForEach-Object { Save-Observation @{id="window-$_";pid=1;windowId=$_} }
if ($script:observations.Count -ne 32 -or $script:observations.Contains('window-1')) { throw 'Cache is not bounded' }
class PortalWindow {
    static [object[]] $candidates
    static [int] $front
    static [int] $probeCount
    static [int] $starts
    static [object] $tray
    static [object] $replacement
    static [int] Start([string] $path, [bool] $activate) {
        if (-not $activate -or $path -ne 'test-launcher') { throw 'Unexpected launch' }
        [PortalWindow]::starts++
        if ([PortalWindow]::replacement) {
            [PortalWindow]::candidates += [PortalWindow]::replacement
        } else {
            [PortalWindow]::tray.Hidden = $false
        }
        [PortalWindow]::front = [PortalWindow]::tray.Pid
        return 10001
    }
    static [int] Integrity([int] $id) { if ($id -eq 70001) { return 12288 }; return 8192 }
    static [object[]] Windows() { return [PortalWindow]::Windows($false) }
    static [object[]] Windows([bool] $discovery) {
        return @([PortalWindow]::candidates | Where-Object { $_.Title -and ($discovery -or -not $_.Hidden) })
    }
    static [object] Describe([IntPtr] $handle) { return [PortalWindow]::candidates[0] }
    static [bool] IsForeground([IntPtr] $handle) {
        return [PortalWindow]::front -ne 0 -and $handle.ToInt64() -eq [PortalWindow]::activeId
    }
    static [long] $activeId
    static [void] CheckResponsive([IntPtr] $handle) { [PortalWindow]::probeCount++; throw 'window_not_responding' }
}
function Is-ProtectedProcess([int] $processId) { return $processId -eq 70002 }
function Assert-Available {}
$script:protectedApps='bitwarden'
$frame=@{Left=0;Top=0;Right=200;Bottom=100}
$self=[System.Diagnostics.Process]::GetCurrentProcess()
$script:sessionId = $self.SessionId
[PortalWindow]::candidates=@(
  @{Id=1;Pid=$PID;OwnerId=0;OwnerPid=0;Title='fixture';Dialog=$false;Frame=$frame;Enabled=$false},
  @{Id=2;Pid=70001;OwnerId=1;OwnerPid=$PID;Title='picker';Dialog=$true;Frame=$frame;Enabled=$true},
  @{Id=3;Pid=70002;OwnerId=1;OwnerPid=$PID;Title='protected';Dialog=$true;Frame=$frame},
  @{Id=4;Pid=70003;OwnerId=1;OwnerPid=$PID;Title='unrelated';Dialog=$false;Frame=$frame},
  @{Id=5;Pid=70004;OwnerId=1;OwnerPid=$PID;Title='Bitwarden';Dialog=$true;Frame=$frame}
)
$windows=@(Get-Windows "pid:$PID")
if ($windows.Count -ne 2 -or $windows[1].ownerId -ne 1 -or -not $windows[1].dialog) { throw 'Unexpected window ownership' }
function Resolve-ShellApplication($name) { return [IO.Path]::Combine([IO.Path]::GetTempPath(), 'OtherInstall', $self.ProcessName + '.exe') }
Expect-Error app_not_found { Get-Windows 'fixture' }
$state=@{pid=$PID;windowId=1;ownerId=0;ownerPid=0;dialog=$false;title='fixture'}
Expect-Error target_changed { Assert-Window $state $true }
[PortalWindow]::candidates[0].Enabled=$true
[PortalWindow]::candidates[0].OwnerId=999
Expect-Error target_changed { Assert-Window $state $true }
Expect-Error target_elevated { Assert-InputAllowed 70001 }
Expect-Error foreground_required { Assert-Foreground $state $null @{} }
if ([PortalWindow]::probeCount -ne 0) { throw 'A rejected target was probed' }
[PortalWindow]::candidates[0].OwnerId=0
try { Assert-Window $state; throw 'Hung target was accepted' } catch {
    if ($_.Exception.Message -notlike '*window_not_responding*') { throw }
}
if ([PortalWindow]::probeCount -ne 1) { throw 'Expected exactly one hang probe' }
$launch = Get-LaunchResult $self $false $false
if ($launch.launched -or $launch.delivery -ne 'background' -or -not $launch.hasOnScreenWindow) { throw 'Reusing an app must report measured delivery' }
[PortalWindow]::front=$PID
[PortalWindow]::activeId=1
if ((Get-LaunchResult $self $true $false).delivery -ne 'foreground') { throw 'Unexpected foreground acquisition was not reported' }
if ($null -ne (Find-LaunchTarget $self.Path 'signer' ([DateTime]::UtcNow.AddDays(1)))) { throw 'Handoff selected an old process' }
[PortalWindow]::front=0
[PortalWindow]::candidates=@(@{Id=2;Pid=$PID;Title='';Enabled=$true;Frame=$frame})
Expect-Error app_launch_failed { Open-RunningApp $self 'test-launcher' $true }
$main=@{Id=1;Pid=$PID;Title='Chat';Enabled=$true;Frame=$frame;Hidden=$true}
[PortalWindow]::tray=$main
[PortalWindow]::candidates+=$main
$hidden=Open-RunningApp $self 'test-launcher' $false
if ($hidden.hasOnScreenWindow -or $hidden.launched -or [PortalWindow]::starts) { throw 'A notification was selected or the tray app was opened without activation' }
[PortalWindow]::candidates+=@{Id=4;Pid=70001;Title='Elevated';Hidden=$true}
Expect-Error target_elevated { Open-RunningApp @{Id=70001} 'test-launcher' $true }
[PortalWindow]::activeId=1
$restored=Open-RunningApp $self 'test-launcher' $true
if ($restored.pid -ne $PID -or $restored.launched -or -not $restored.hasOnScreenWindow -or $restored.delivery -ne 'foreground') { throw 'The original window was not restored' }
$null=Open-RunningApp $self 'test-launcher' $true
if ([PortalWindow]::starts -ne 1) { throw 'The visible app was relaunched' }
[PortalWindow]::activeId=2
if ((Get-LaunchResult $self $false $false 1).delivery -ne 'background') { throw 'A different foreground window in the same process was accepted' }
$main.Hidden=$true
[PortalWindow]::front=0
[PortalWindow]::activeId=3
[PortalWindow]::replacement=@{Id=3;Pid=$PID;Title='Chat';Enabled=$true;Frame=$frame}
$reopened=Open-RunningApp $self 'test-launcher' $true
if (-not $reopened.hasOnScreenWindow -or $reopened.pid -ne $PID -or [PortalWindow]::starts -ne 2) { throw 'Recreated window was not matched to the running app' }
[PortalWindow]::replacement.Hidden=$true
Expect-Error app_ambiguous { Open-RunningApp $self 'test-launcher' $true }
if ([PortalWindow]::starts -ne 2) { throw 'Ambiguous tray windows caused an extra launch' }
Write-Output 'target validation passed'
`;
  const output = execFileSync(shell, ['-NoProfile', '-NonInteractive', '-Command', code], {
    env: { ...process.env, PORTAL_COMPUTER_TEST_SCRIPT: script }, encoding: 'utf8', timeout: 15000,
  });
  assert.match(output, /target validation passed/);
});
