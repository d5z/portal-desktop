import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import path from 'node:path';
import installer from '../../desktop/windows-installer.json' with { type: 'json' };
import { createInterface } from 'node:readline';

const editorSource = `
$ErrorActionPreference='Stop'
[Console]::OutputEncoding=New-Object System.Text.UTF8Encoding($false)
Add-Type -AssemblyName System.Windows.Forms
Add-Type -ReferencedAssemblies System.Windows.Forms @"
using System;
using System.Runtime.InteropServices;
using System.Text;
public static class Editor {
  public static IntPtr Threaded(IntPtr parent, int width, int height) {
    IntPtr handle = IntPtr.Zero;
    var ready = new System.Threading.ManualResetEvent(false);
    var worker = new System.Threading.Thread(() => {
      handle = CreateWindowEx(0, "EDIT", "original", 0x50000044, 0, 0, width, height, parent, IntPtr.Zero, IntPtr.Zero, IntPtr.Zero);
      ready.Set();
      System.Windows.Forms.Application.Run();
    });
    worker.IsBackground = true;
    worker.SetApartmentState(System.Threading.ApartmentState.STA);
    worker.Start();
    // Creating a child on another thread sends messages to the parent.
    while (!ready.WaitOne(10)) System.Windows.Forms.Application.DoEvents();
    ready.Dispose();
    return handle;
  }
  [DllImport("user32.dll", CharSet=CharSet.Unicode)]
  public static extern IntPtr CreateWindowEx(int ex,string name,string text,int style,int x,int y,int width,int height,IntPtr parent,IntPtr menu,IntPtr instance,IntPtr param);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern bool SetWindowText(IntPtr window,string value);
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr handle);
  [DllImport("user32.dll")] public static extern IntPtr SetFocus(IntPtr window);
  [DllImport("user32.dll")] public static extern int SendMessage(IntPtr window,int msg,int from,int to);
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetWindowText(IntPtr window,StringBuilder text,int size);
}
"@
$window=New-Object System.Windows.Forms.Form
$window.Text=$env:TEST_WINDOW_TITLE
$window.Width=450
$window.Height=330
$window.Show()
if ($env:TEST_EDITOR -eq 'threaded') {
  $edit=[Editor]::Threaded($window.Handle,$window.ClientSize.Width,$window.ClientSize.Height)
} elseif ($env:TEST_EDITOR) {
  $box=if ($env:TEST_EDITOR -eq 'rich') { New-Object System.Windows.Forms.RichTextBox } else { New-Object System.Windows.Forms.TextBox }
  $box.Multiline=$true
  $box.Dock='Fill'
  $box.Text='original'
  if ($env:TEST_EDITOR -eq 'readonly') { $box.ReadOnly=$true }
  if ($env:TEST_EDITOR -eq 'password') { $box.PasswordChar='*' }
  if ($env:TEST_EDITOR -eq 'single') { $box.Multiline=$false }
  $window.Controls.Add($box)
  if ($env:TEST_EDITOR -eq 'multiple') {
    $other=New-Object System.Windows.Forms.TextBox
    $other.Multiline=$true
    $window.Controls.Add($other)
  }
  $edit=$box.Handle
} else {
  $edit=[Editor]::CreateWindowEx(0,'EDIT','original',0x50000044,0,0,$window.ClientSize.Width,$window.ClientSize.Height,$window.Handle,0,0,0)
}
if (!$edit.ToInt64()) { throw 'Failed to create test edit control' }
[Editor]::SendMessage($edit,0xb1,0,0)|Out-Null
$timer=New-Object System.Windows.Forms.Timer
$timer.Interval=50
$reader=New-Object System.IO.StreamReader([Console]::OpenStandardInput())
$script:inputTask=$reader.ReadLineAsync()
$timer.add_Tick({
  if ($script:inputTask.IsCompleted) {
    $command=$script:inputTask.Result
    if (!$command) { $window.Close(); return }
    if ($command -eq 'focus') { $window.Activate(); [Editor]::SetFocus($edit)|Out-Null }
    if ($command.StartsWith('handoff ') -and [Editor]::GetForegroundWindow() -eq $window.Handle) {
      [Editor]::SetForegroundWindow([IntPtr]::new([long]$command.Substring(8)))|Out-Null
    }
    if ($command -eq 'minimize') { $window.WindowState='Minimized' }
    if ($command -eq 'fill') {
      [Editor]::SetWindowText($edit,(1..130 -join [Environment]::NewLine))|Out-Null
      [Editor]::SendMessage($edit,0xb1,0,0)|Out-Null
      [Editor]::SendMessage($edit,0xb7,0,0)|Out-Null
    }
    if ($command -eq 'caret') { [Editor]::SendMessage($edit,0xb1,0,0)|Out-Null }
    if ($command -eq 'limit') {
      $length=[Editor]::SendMessage($edit,0x0e,0,0)
      [Editor]::SendMessage($edit,0xb1,$length,$length)|Out-Null
      [Editor]::SendMessage($edit,0xc5,($length+1),0)|Out-Null
    }
    if ($command -eq 'reset-on-select') {
      $box.add_SelectionChanged({ if ($box.SelectionStart -gt 0) { $box.Select(0,0) } })
    }
    if ($command -eq 'select') { [Editor]::SendMessage($edit,0xb1,0,3)|Out-Null }
    if ($command -eq 'foreground') {
      [Console]::WriteLine([int]([Editor]::GetForegroundWindow() -eq $window.Handle))
    } elseif ($command -eq 'minimized') {
      [Console]::WriteLine([int]($window.WindowState -eq 'Minimized'))
    } elseif ($command -eq 'top') {
      [Console]::WriteLine([Editor]::SendMessage($edit,0xce,0,0))
    } elseif ($command -eq 'value') {
      $value=New-Object System.Text.StringBuilder(256)
      [Editor]::GetWindowText($edit,$value,$value.Capacity)|Out-Null
      [Console]::WriteLine($value.ToString())
    } else { [Console]::WriteLine([Editor]::SendMessage($edit,0xb0,0,0) -band 0xffff) }
    $script:inputTask=$reader.ReadLineAsync()
  }
})
$timer.Start()
[Console]::WriteLine('ready')
[System.Windows.Forms.Application]::Run($window)
`;

export async function documentWindow(editor = false, helper = '') {
  const title = 'Document ' + randomUUID();
  const source = `
$ErrorActionPreference='Stop'
Add-Type -AssemblyName PresentationFramework
Add-Type @"
using System;
using System.Runtime.InteropServices;
public class WindowFocus {
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr hwnd, out int pid);
  [DllImport("user32.dll")] static extern bool PostMessage(IntPtr hwnd, int msg, int key, int pos);
  [DllImport("user32.dll")] static extern bool GetWindowRect(IntPtr hwnd, out Rect rect);
  struct Rect { public int left, top, right, bottom; }
  // Send synthetic events only to the packaged picker. Never move the real pointer.
  public static bool Select(IntPtr fixture, string command) {
    var picker = GetForegroundWindow();
    int pid;
    GetWindowThreadProcessId(picker, out pid);
    if (pid == 0 || !String.Equals(System.Diagnostics.Process.GetProcessById(pid).MainModule.FileName,
        Environment.GetEnvironmentVariable("TEST_PICKER"), StringComparison.OrdinalIgnoreCase)) return false;
    if (command == "escape") return PostMessage(picker, 0x100, 27, 0);
    Rect screen, doc;
    if (!GetWindowRect(picker, out screen) || !GetWindowRect(fixture, out doc)) return false;
    int x = (doc.left + doc.right)/2 - screen.left;
    int y = (doc.top + doc.bottom)/2 - screen.top;
    int start = (y + 16) << 16 | (x + 24), end = (y - 16) << 16 | (x - 24);
    return PostMessage(picker, 0x201, 1, start) && PostMessage(picker, 0x200, 1, end)
      && PostMessage(picker, 0x202, 0, end);
  }
}
"@
$window=New-Object Windows.Window
$window.Title=$env:TEST_WINDOW_TITLE
$window.Width=450
$window.Height=330
$window.ShowActivated=$false
if ($env:TEST_PICKER) { $window.Topmost=$true; $window.WindowStartupLocation='CenterScreen' }
$doc=New-Object Windows.Controls.RichTextBox
$doc.IsReadOnly=$true
$doc.VerticalScrollBarVisibility='Visible'
$doc.Background=[Windows.Media.Brushes]::LightSkyBlue
$doc.AppendText((1..130 -join [Environment]::NewLine))
$window.Content=$doc
[Windows.Input.FocusManager]::SetFocusedElement($window,$doc)
$window.Show()
$timer=New-Object Windows.Threading.DispatcherTimer
$timer.Interval=[TimeSpan]::FromMilliseconds(50)
$reader=New-Object System.IO.StreamReader([Console]::OpenStandardInput())
$script:inputTask=$reader.ReadLineAsync()
$timer.add_Tick({
  if ($script:inputTask.IsCompleted) {
    $command=$script:inputTask.Result
    if (!$command) { $window.Close(); return }
    if ($command -eq 'focus') { $window.Activate()|Out-Null; $doc.Focus()|Out-Null }
    if ($command -eq 'rename') { $window.Title='Changed' }
    if ($command -eq 'escape' -or $command -eq 'drag') {
      $handle=(New-Object System.Windows.Interop.WindowInteropHelper($window)).Handle
      [Console]::WriteLine([int][WindowFocus]::Select($handle,$command))
    } elseif ($command -eq 'focused') {
      $handle=(New-Object System.Windows.Interop.WindowInteropHelper($window)).Handle
      [Console]::WriteLine([int]([WindowFocus]::GetForegroundWindow() -eq $handle -and $doc.IsKeyboardFocusWithin))
    } else { [Console]::WriteLine($doc.VerticalOffset) }
    $script:inputTask=$reader.ReadLineAsync()
  }
})
$timer.Start()
$window.add_Closed({$timer.Stop();[Windows.Threading.Dispatcher]::ExitAllFrames()})
[Console]::WriteLine('ready')
[Windows.Threading.Dispatcher]::Run()
`;
  const child = spawn(
    path.join(process.env.SystemRoot, 'System32/WindowsPowerShell/v1.0/powershell.exe'),
    [
      '-NoProfile',
      '-NonInteractive',
      '-STA',
      '-WindowStyle',
      'Hidden',
      '-Command',
      editor ? editorSource : source,
    ],
    {
      windowsHide: true,
      env: {
        ...process.env,
        TEST_WINDOW_TITLE: title,
        TEST_PICKER: helper,
        TEST_EDITOR: typeof editor === 'string' ? editor : '',
      },
    },
  );
  child.stderr.pipe(process.stderr);
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  const next = async () => (await lines.next()).value;
  const timeout = setTimeout(() => child.kill(), 90000);
  child.once('close', () => clearTimeout(timeout));
  assert.equal(await next(), 'ready');
  return {
    title,
    async command(value) {
      child.stdin.write(value + '\n');
      return value === 'value' ? await next() : Number(await next());
    },
    close() {
      child.stdin.end();
    },
  };
}

export async function verifyNative({ page, chat, call, list, application, promptCount }) {
  assert.equal(process.platform, 'win32');
  const change = async (capability, enabled) =>
    page.evaluate(
      async ({ capability, enabled }) => {
        const { scope, revision } = await window.beings.devicePermissions();
        return window.beings.changeDevicePermission(scope, revision, {
          kind: 'switch',
          capability,
          enabled,
        });
      },
      { capability, enabled },
    );
  const capture = 'portal_screen_capture';
  const control = 'portal_input_control';
  assert(
    !(await list()).some((name) => [capture, control, 'portal_desktop_action'].includes(name)),
  );
  await change('screenCapture', true);
  assert((await list()).includes(capture));
  assert(!(await list()).includes(control));
  const clickRequest = '请调用 portal_desktop_action，使用 clickEditor 定位光标。';
  const initialPrompts = promptCount();
  await chat.step(page, clickRequest, async (meta) => {
    const legacy = await call(
      '',
      'portal_desktop_action',
      {
        action: 'clickEditor',
        xPercent: 25,
        yPercent: 75,
      },
      meta,
    );
    assert(legacy.result.isError);
    assert.match(JSON.stringify(legacy), /Device access disabled: inputControl/);
  });
  await chat.step(page, clickRequest, async (meta) => {
    const blocked = await call('', capture, { action: 'captureWindow' }, meta);
    assert(blocked.result.isError);
    assert.match(JSON.stringify(blocked), /Device access disabled: inputControl/);
    const repeated = await call('', capture, { action: 'captureDesktop' }, meta);
    assert(repeated.result.isError);
    assert.match(JSON.stringify(repeated), /Device request stopped/);
    assert.equal(await page.locator('#tool-approval-dialog[open]').count(), 0);
  });
  for (const args of [
    { action: 'pageDown' },
    { action: 'captureWindow', handle: 1 },
    { action: 'captureRegion', region: '0,0,100,100' },
    { action: 'clickEditor', xPercent: 20, yPercent: 80 },
    { action: 'typeText', text: 'blocked' },
    { action: 'contactEmail' },
    { action: 'remindersDay' },
    { action: 'calendarDay' },
  ]) {
    await chat.step(page, 'invalid scope', async (meta) => {
      const reply = await call('', capture, args, meta);
      assert(reply.result.isError);
      assert.doesNotMatch(JSON.stringify(reply), /Device request stopped/);
    });
  }
  assert.equal(promptCount(), initialPrompts);
  const regionOnly = process.argv.includes('--region-capture');
  const helper = path.join(
    path.dirname(await application.evaluate(({ app }) => app.getPath('exe'))),
    'resources',
    installer.desktopHelper,
  );
  let doc = await documentWindow(false, regionOnly ? helper : '');
  try {
    const dialog = page.locator('#tool-approval-dialog[open]');
    const button = (name) => dialog.getByRole('button', { name, exact: true });
    const selectWindow = async (scan = true) => {
      if (scan) await button('选择窗口').click();
      const select = dialog.locator('select');
      await select.waitFor({ timeout: 5000 });
      const option = await select.evaluate(
        (select, title) =>
          Array.from(select.options)
            .filter((v) => v.textContent.endsWith(title))
            .map((v) => v.value),
        doc.title,
      );
      assert.equal(option.length, 1);
      await select.selectOption(option[0]);
    };
    const requests = {
      captureDesktop: '请截取整个屏幕，先放入草稿。',
      captureWindow: '请截取我选定的窗口，先放入草稿。',
      captureRegion: '请让我框选矩形区域截图，先放入草稿。',
      pageDown: '请把我选定的文档向下翻一页。',
      pageUp: '请把我选定的文档向上翻一页。',
      scrollDown: '请在我选定的文档中向下滚动一次。',
      scrollUp: '请在我选定的文档中向上滚动一次。',
      clickEditor: '请在我选择的编辑区内点击定位。',
      typeText: '请在我选定的编辑区内插入已核对的文字。',
    };
    const step = (action, run, fields = {}) =>
      chat.step(page, requests[action], async (meta) => {
        const result = call(
          '',
          action.startsWith('capture') ? capture : control,
          { action, ...fields },
          meta,
        );
        await Promise.race([
          dialog.waitFor(),
          result.then(() => assert.fail('Missing desktop approval')),
        ]);
        await dialog.getByText(requests[action], { exact: true }).waitFor();
        await run();
        const reply = await result.catch(async (error) => {
          console.error(action, await dialog.locator('strong[role=status]').allTextContents());
          throw error;
        });
        assert(!reply.result.isError);
        assert(!JSON.stringify(reply).includes(doc.title));
        return JSON.stringify(reply);
      });
    await step('captureDesktop', async () => {
      await button('仅本次截屏').waitFor();
      assert.deepEqual(await dialog.locator('footer button').allTextContents(), [
        '拒绝',
        '仅本次截屏',
      ]);
      assert.equal(await dialog.locator('footer select').count(), 0);
      await dialog.screenshot({ path: 'test-results/native-desktop-consent.png' });
      assert.equal(await dialog.locator('select').count(), 0);
      await button('拒绝').press('Enter');
    });
    assert.equal(await page.locator('#pending-files .pending-file-preview').count(), 0);
    if (regionOnly) {
      const selectRegion = (command) =>
        step('captureRegion', async () => {
          await button('框选区域截屏').waitFor();
          assert.deepEqual(await dialog.locator('footer button').allTextContents(), [
            '拒绝',
            '框选区域截屏',
          ]);
          await button('框选区域截屏').press('Enter');
          const deadline = Date.now() + 6000;
          while (!(await doc.command(command))) {
            assert(Date.now() < deadline, 'Region picker did not receive focus');
          }
        });
      const preview = page.locator('#pending-files .pending-file-preview');
      await selectRegion('escape');
      assert.equal(await preview.count(), 0);
      const result = await selectRegion('drag');
      assert.match(result, /local draft/);
      await preview.waitFor();
      const sample = await preview.evaluate(async (img) => {
        await img.decode();
        const ctx = document.createElement('canvas').getContext('2d');
        ctx.drawImage(img, 0, 0);
        return [img.naturalWidth, img.naturalHeight, ...ctx.getImageData(5, 5, 1, 1).data];
      });
      assert.deepEqual(sample, [48, 32, 135, 206, 250, 255]);
      assert.equal(await preview.count(), 1);
      console.log(
        'PASS Esc cancels, reverse drag captures only 48 x 32 fixture pixels into one draft',
      );
      return;
    }
    const receipt = await step('captureWindow', async () => {
      await selectWindow();
      await dialog.screenshot({ path: 'test-results/native-window-consent.png' });
      await button('仅本次截屏').click();
    });
    assert.match(receipt, /local draft/);
    const preview = page.locator('#pending-files .pending-file-preview');
    await preview.waitFor();
    const colors = await preview.evaluate(async (img) => {
      await img.decode();
      const canvas = document.createElement('canvas');
      canvas.width = img.naturalWidth;
      canvas.height = img.naturalHeight;
      const ctx = canvas.getContext('2d');
      ctx.drawImage(img, 0, 0);
      return [...ctx.getImageData(canvas.width / 2, canvas.height / 2, 1, 1).data];
    });
    assert.deepEqual(colors, [135, 206, 250, 255]);
    await change('inputControl', true);
    assert((await list()).includes(control));
    await chat.step(page, clickRequest, async (meta) => {
      const blocked = await call('', capture, { action: 'captureWindow' }, meta);
      assert(blocked.result.isError);
      assert.match(JSON.stringify(blocked), /does not match/);
      assert.equal(await dialog.count(), 0);
    });
    console.log('PASS no capture substitute with input control disabled or enabled');
    await application.evaluate(({ Tray }) => {
      const original = Tray.prototype.setContextMenu;
      Tray.prototype.setContextMenu = function (menu) {
        globalThis.testControlMenu = menu.items.map((item) => item.label);
        return original.call(this, menu);
      };
    });
    // Simulate Windows declining foreground activation. Hold the reviewed
    // command in this isolated test until manual focus or cancellation.
    const denyActivation = async () => {
      await application.evaluate(() => {
        const prototype = process.getBuiltinModule('node:child_process').ChildProcess.prototype;
        const spawn = prototype.spawn;
        prototype.spawn = function (options) {
          const result = spawn.call(this, options);
          if (options.args[1] === 'pageDown') {
            prototype.spawn = spawn;
            const write = this.stdin.write.bind(this.stdin);
            this.stdin.write = (command) => {
              globalThis.resumeControl = () => write(command);
              this.stdout.push(Buffer.from('M'));
              return true;
            };
          }
          return result;
        };
      });
      await selectWindow();
      await button('仅本次允许').click();
      await dialog.getByText('未能自动切换，请手动切换到选定的文档。').waitFor({ timeout: 5000 });
    };
    await step('pageDown', async () => {
      await denyActivation();
      await dialog.screenshot({ path: 'test-results/native-control-consent.png' });
      const shown = await application.evaluate((_, title) => {
        const labels = globalThis.testControlMenu;
        return (
          labels?.some((label) => label?.endsWith(title)) &&
          labels.includes('暂停控制') &&
          labels.includes('停止控制')
        );
      }, doc.title);
      assert.equal(shown, true);
      assert(await button('停止').isVisible());
      await button('暂停控制').click();
      await dialog.getByText('控制已暂停，请重新选择窗口后继续。').waitFor();
      await button('拒绝').click();
    });
    assert.equal(await doc.command('position'), 0);
    assert.equal(
      await application.evaluate(() => globalThis.testControlMenu.includes('停止控制')),
      false,
    );
    const cancelled = await step('pageDown', async () => {
      await denyActivation();
      await application.evaluate(({ powerMonitor }) => powerMonitor.emit('lock-screen'));
      await dialog.waitFor({ state: 'hidden' });
      await application.evaluate(({ powerMonitor }) => powerMonitor.emit('unlock-screen'));
      await doc.command('focus');
    });
    assert.doesNotMatch(cancelled, /Moved/);
    assert.equal(await doc.command('position'), 0);
    assert.equal(
      await application.evaluate(() => globalThis.testControlMenu.includes('停止控制')),
      false,
    );
    console.log('PASS injected lock drops approved control before focus, unlock does not scroll');
    await application.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].focus());
    const manual = await step('pageDown', async () => {
      await denyActivation();
      await doc.command('focus');
      // WPF can report local focus while a different application owns the foreground.
      assert.equal(
        await doc.command('focused'),
        1,
        'Manual switch did not focus the test document',
      );
      await application.evaluate(() => globalThis.resumeControl());
    });
    assert.match(manual, /Moved/);
    const offset = await doc.command('position');
    assert(offset > 0);
    console.log('PASS simulated activation denial, manual focus resumes the same operation');
    await application.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].focus());
    const scroll = await step('pageDown', async () => {
      await selectWindow();
      await button('仅本次允许').click();
    });
    assert.match(scroll, /Moved/);
    assert((await doc.command('position')) > offset);
    await application.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].focus());
    await step('captureWindow', async () => {
      await selectWindow();
      await doc.command('rename');
      await button('仅本次截屏').click();
      await dialog.getByText(/无法核实所需画面/).waitFor();
      await button('拒绝').click();
    });
    assert.equal(await preview.count(), 1);
    doc.close();
    doc = await documentWindow(true);
    // Playwright can click a background Electron window. Model a real
    // approval by returning foreground from our own editor before clicking.
    const clientHandle = await (
      await application.browserWindow(page)
    ).evaluate((window) => window.getNativeWindowHandle().readUInt32LE());
    const focusClient = async () => {
      await doc.command('handoff ' + clientHandle);
      await application.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].focus());
    };
    await focusClient();
    const apply = (name) => button(name).click();
    assert.equal(await doc.command('position'), 0);
    const status = await call('', 'portal_status', {});
    const place = JSON.parse(status.result.content[0].text).portal.name;
    assert(place);
    const click = await step(
      'clickEditor',
      async () => {
        await selectWindow();
        await dialog.getByText('点击位置', { exact: true }).waitFor();
        await dialog.getByText(/向右 80%，向下 4%/).waitFor();
        await dialog.screenshot({ path: 'test-results/native-click-consent.png' });
        await apply('单击一次定位光标');
      },
      { xPercent: 80, yPercent: 4, text: '', place },
    );
    assert.match(click, /Clicked once/);
    assert.equal(await doc.command('position'), 'original'.length);
    await focusClient();
    const text = ' 项目 +^% 字面输入';
    const insert = await step(
      'typeText',
      async () => {
        await selectWindow();
        await dialog.getByText('插入内容', { exact: true }).waitFor();
        assert.equal(await dialog.locator('dd bdi').last().textContent(), text);
        await dialog.screenshot({ path: 'test-results/native-insert-consent.png' });
        await apply('插入一次文字');
      },
      { text, place, xPercent: null, yPercent: null },
    );
    assert.match(insert, /Inserted the reviewed text/);
    assert(!insert.includes(text));
    assert.equal(await doc.command('value'), 'original' + text);
    for (const command of ['select', 'limit']) {
      await doc.command(command);
      await focusClient();
      await step(
        'typeText',
        async () => {
          await selectWindow();
          await apply('插入一次文字');
          await dialog.getByText(/无法安全控制此文档/).waitFor({ timeout: 5000 });
          await focusClient();
          await button('拒绝').click();
        },
        { text: 'do not replace or truncate' },
      );
      assert.equal(await doc.command('value'), 'original' + text);
    }
    console.log(
      'PASS caret click, one approved literal Unicode insertion, refusal to replace or truncate',
    );

    // The helper lists real desktop windows. Exercise empty-state recovery
    // when there are no compatible editors already open on the user's desktop.
    doc.close();
    const excluded = [];
    try {
      for (const kind of ['readonly', 'single', 'password', 'multiple'])
        excluded.push(await documentWindow(kind));
      await focusClient();
      await step(
        'clickEditor',
        async () => {
          await button('选择窗口').click();
          const select = dialog.locator('select');
          const retry = button('重新检测');
          await retry.or(select).waitFor();
          if (await retry.isVisible()) {
            await dialog.getByText(/未找到支持的编辑窗口/).waitFor();
            assert.deepEqual(await dialog.locator('footer button').allTextContents(), [
              '拒绝',
              '重新检测',
            ]);
            await dialog.screenshot({ path: 'test-results/native-editor-empty.png' });
            doc = await documentWindow('rich');
            await doc.command('focus');
            await doc.command('caret');
            await focusClient();
            await retry.click();
            await select.waitFor();
            assert.equal(await select.inputValue(), '');
            assert(await button('单击一次定位光标').isDisabled());
            assert.equal(await doc.command('position'), 0);
            await selectWindow(false);
            await apply('单击一次定位光标');
            console.log('PASS empty editor list, rescan, explicit selection and one review');
          } else {
            for (const item of excluded) assert(!(await select.textContent()).includes(item.title));
            await button('拒绝').click();
            console.log('Other eligible windows open, empty-state UI skipped');
          }
        },
        { xPercent: 50, yPercent: 20 },
      );
    } finally {
      for (const item of excluded) item.close();
    }
    for (const kind of ['text', 'rich', 'threaded']) {
      doc.close();
      console.log('Testing automatic activation', kind);
      doc = await documentWindow(kind);
      await doc.command('focus');
      await doc.command('caret');
      await focusClient();
      const clicked = await step(
        'clickEditor',
        async () => {
          await selectWindow();
          await apply('单击一次定位光标');
        },
        { xPercent: 50, yPercent: 20 },
      );
      assert.match(clicked, /Clicked once/);
      assert.equal(await doc.command('position'), 'original'.length);
      await focusClient();
      const inserted = await step(
        'typeText',
        async () => {
          await selectWindow();
          await apply('插入一次文字');
        },
        { text },
      );
      assert.match(inserted, /Inserted the reviewed text/);
      assert.equal(await doc.command('value'), 'original' + text);
      await doc.command('fill');
      let position = 0;
      for (const yPercent of [20, 80]) {
        await focusClient();
        if (yPercent === 80) await doc.command('minimize');
        const result = await step(
          'clickEditor',
          async () => {
            await selectWindow();
            if (yPercent === 80) assert.equal(await doc.command('minimized'), 1);
            assert.equal(await doc.command('foreground'), 0);
            await apply('单击一次定位光标');
          },
          { xPercent: 50, yPercent },
        );
        assert.match(result, /Clicked once/);
        assert.equal(await doc.command('minimized'), 0);
        assert.equal(await doc.command('foreground'), 1);
        const next = await doc.command('position');
        assert(next > position, 'caret must move down the document');
        position = next;
      }
      assert.equal(await doc.command('top'), 0);
      await focusClient();
      await step('pageDown', async () => {
        await selectWindow();
        await apply('仅本次允许');
      });
      assert((await doc.command('top')) > 0);
      if (kind === 'rich') {
        for (const action of ['pageUp', 'scrollDown', 'scrollUp']) {
          await focusClient();
          const previous = await doc.command('top');
          const moved = await step(action, async () => {
            await selectWindow();
            await apply('仅本次允许');
          });
          assert.match(moved, /Moved/);
          const current = await doc.command('top');
          assert(action === 'scrollDown' ? current > previous : current < previous);
        }
        await doc.command('caret');
        await doc.command('reset-on-select');
        await focusClient();
        const mismatch = await step(
          'clickEditor',
          async () => {
            await selectWindow();
            await apply('单击一次定位光标');
          },
          { xPercent: 40, yPercent: 60 },
        );
        assert.match(mismatch, /effect is unconfirmed/);
        assert.equal(await doc.command('position'), 0);
        console.log('PASS scroll and page both directions, changed caret reported unverified');
      }
      console.log(
        'PASS automatic activation, minimized restore, positioning, insertion and paging',
        kind,
      );
    }
    console.log(
      'PASS isolated window pixels, no full screen capture, renamed window denied, pause and one focused page step',
    );
  } finally {
    doc.close();
  }
}
