import { spawn } from 'node:child_process';
import { createWriteStream } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { finished } from 'node:stream/promises';
import path from 'node:path';
import { backgroundCoverage } from '../tests/support/desktop.mjs';
import { portalSource, requirePortalSource } from './portal-source.mjs';

const flags = new Set(process.argv.slice(2));
if ([...flags].some(flag => !['--reuse-package', '--help'].includes(flag))) throw new Error('支持的参数：--reuse-package、--help');
if (flags.has('--help')) {
  console.log('npm run test:all [-- --reuse-package]\n默认验证 TypeScript、JS 单元测试、Rust 测试，构建 Portal/客户端，再执行桌面与 Town E2E。--reuse-package 测试现有客户端包，并为源码测试准备最新资源。');
  process.exit(0);
}
const directory = path.resolve('test-results');
await mkdir(directory, { recursive: true });
const source = portalSource;
const report = { startedAt: new Date().toISOString(), platform: process.platform, arch: process.arch,
  portalSource: source, reusedPackage: flags.has('--reuse-package'), background: backgroundCoverage(), status: 'running', steps: [] };
async function persist() {
  await writeFile(path.join(directory, 'summary.json'), JSON.stringify(report, null, 2));
  await writeFile(path.join(directory, 'summary.md'), `# Desktop test results\n\nStatus: **${report.status}** · ${report.platform}/${report.arch}\n\n` +
    (report.error ? `${report.error}\n\n` : '') +
    `Background lifecycle: ${report.background.enabled ? 'included in desktop E2E (see step outcome)' : 'SKIPPED — ' + report.background.reason}\n\n` +
    '| Step | Result | Seconds |\n| --- | --- | ---: |\n' + report.steps.map(step => `| ${step.name} | ${step.status} | ${step.seconds} |`).join('\n') + '\n');
}
async function step(name, file, args, cwd = process.cwd(), env = process.env) {
  console.log(`\n[${name}]`);
  const start = Date.now();
  const log = createWriteStream(path.join(directory, name + '.log'));
  let result;
  try {
    result = await new Promise((resolve, reject) => {
      const child = spawn(file, args, { cwd, shell: false, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], env });
      for (const stream of [child.stdout, child.stderr]) stream.on('data', data => { log.write(data); process.stdout.write(data); });
      child.once('error', reject);
      child.once('close', (code, signal) => resolve({ code, signal }));
    });
  } catch (error) { log.write(String(error) + '\n'); result = { code: 1, error: String(error) }; }
  finally { log.end(); await finished(log); }
  const status = result.code === 0 ? 'passed' : 'failed';
  report.steps.push({ name, status, seconds: Number(((Date.now() - start) / 1000).toFixed(2)), ...result });
  await persist();
  if (status === 'failed') {
    const message = `${name} 失败，详见 test-results/${name}.log`;
    const prefix = process.env.GITHUB_ACTIONS === 'true' ? `::error title=${name}::` : '';
    console.error(prefix + message);
    // Build failures invalidate downstream fixtures. Independent test failures
    // must still collect the remaining checks, then fail the overall run.
    if (['typecheck', 'prepare-desktop', 'package'].includes(name)) throw new Error(message);
  }
}
const npm = (name, args = []) => {
  if (!process.env.npm_execpath) throw new Error('请通过 npm run test:all 启动。');
  return step(name, process.execPath, [process.env.npm_execpath, ...args]);
};
try {
  await persist();
  await requirePortalSource();
  await npm('typecheck', ['run', 'typecheck']);
  await npm('styles-lint', ['run', 'lint:styles']);
  await npm('style-architecture', ['run', 'check:styles']);
  await npm('style-format', ['run', 'format:styles:check']);
  await npm('web-styles-ui', ['run', 'test:web-styles']);
  await npm('react-hooks-lint', ['run', 'lint:react']);
  await npm('chat-hooks', ['run', 'test:chat-hooks']);
  // Build the bundled Portal and renderer assets once, before native Vitest and browser fixtures.
  if (flags.has('--reuse-package')) await npm('prepare-desktop', ['run', 'prepare:desktop']);
  else await npm('package', ['run', 'package']);
  if (process.platform === 'win32') {
    await step('sandbox-cancellation-native', process.execPath, ['tests/windows/windows-sandbox-cancellation-native.mjs']);
    await npm('portal-permissions-native', ['run', 'test:portal-permissions']);
  }
  await npm('unit', ['test', '--', '--reporter=default', '--reporter=junit', '--outputFile.junit=test-results/unit.xml']);
  await npm('menu-keyboard', ['run', 'test:menu-keyboard']);
  await npm('taskbar-icons', ['run', 'test:taskbar-icons']);
  await npm('update-progress', ['run', 'test:update-progress']);
  await step('update-recovery-electron', process.execPath, ['tests/updates/update-recovery-electron.mjs']);
  await npm('town-names', ['run', 'test:town-names']);
  await npm('seed-garden', ['run', 'test:seed-garden']);
  await step('home-library-ui', process.execPath, ['tests/home/home-library-ui.mjs']);
  await step('home-file-formats', process.execPath, ['tests/home/home-file-formats.mjs']);
  await step('being-files-ui', process.execPath, ['tests/attachments/being-files-ui.mjs']);
  await step('home-files-electron', process.execPath, ['tests/home/home-files-electron.mjs']);
  await step('html-preview-electron', process.execPath, ['tests/preview/html-preview-electron.mjs']);
  await step('preview-browser-split', process.execPath, ['tests/preview/preview-browser-split.mjs']);
  await step('sbs-refresh', process.execPath, ['tests/chat/sbs-refresh.mjs']);
  await npm('recent-history', ['run', 'test:recent-history']);
  await step('history-cache', process.execPath, ['tests/chat/history-cache.mjs']);
  await step('chat-history-recovery', process.execPath, ['tests/chat/chat-history-recovery.mjs']);
  await step('chat-history-empty', process.execPath, ['tests/chat/chat-history-empty.mjs']);
  await step('chat-history-window', process.execPath, ['tests/chat/chat-history-window.mjs']);
  await step('chat-history-target', process.execPath, ['tests/chat/chat-history-target.mjs']);
  await step('chat-scene-loading', process.execPath, ['tests/chat/chat-scene-loading.mjs']);
  await step('chat-streaming-text', process.execPath, ['tests/chat/chat-streaming-text.mjs']);
  await step('chat-render-performance', process.execPath, ['tests/chat/chat-render-performance.mjs']);
  await step('chat-lazy-resources', process.execPath, ['tests/chat/chat-lazy-resources.mjs']);
  await npm('settings-navigation', ['run', 'test:settings-navigation']);
  await step('connectors-network', process.execPath, ['tests/connectors/connectors-network-electron.mjs']);
  await step('connector-workspace-electron', process.execPath, ['tests/connectors/connector-workspace-electron.mjs']);
  await step('connectors-navigation', process.execPath, ['tests/connectors/connectors-navigation.mjs']);
  await step('connectors-local-kit', process.execPath, ['tests/connectors/connectors-local-kit.mjs']);
  await step('connectors-credentials', process.execPath, ['tests/connectors/connectors-credentials.mjs']);
  await step('workspace-motion', process.execPath, ['tests/app/workspace-motion.mjs']);
  await step('panel-layout-performance', process.execPath, ['tests/ui/panel-layout-performance.mjs']);
  await step('chat-resize-performance', process.execPath, ['tests/chat/chat-resize-performance.mjs']);
  await step('being-panel-retention', process.execPath, ['tests/chat/being-panel-retention.mjs']);
  // Some engine tests share process-level environment variables; serialize Rust tests.
  const rustArgs = ['test', '--locked', '-p', 'heart-portal', '--', '--test-threads=1'];
  await step('portal-rust', 'cargo', rustArgs, source, { ...process.env, HEART_PORTAL_RUNTIME_DIR: path.resolve('resources/portal-runtime') });
  await step('packaged-resources', process.execPath, ['tests/updates/packaged-resources.mjs']);
  await npm('packaged-runtime', ['run', 'test:packaged-runtime']);
  await step('home-viewer-packaged', process.execPath, ['tests/home/home-viewer-electron.mjs', '--packaged']);
  await npm('model-catalog', ['run', 'test:model-catalog']);
  await step('being-model-network', process.execPath, ['tests/app/being-model-network-electron.mjs']);
  await step('chat-react', process.execPath, ['tests/chat/chat-react.mjs']);
  await npm('chat-surface-interaction', ['run', 'test:chat-surface-interaction']);
  await npm('town-feed-layout', ['run', 'test:town-feed-layout']);
  await step('attachments-ui', process.execPath, ['tests/attachments/attachments-electron.mjs']);
  await step('chat-scroll', process.execPath, ['tests/chat/chat-scroll.mjs']);
  await step('chat-preview-scroll', process.execPath, ['tests/chat/chat-preview-scroll.mjs']);
  await step('chat-scroll-floating-header', process.execPath, ['tests/chat/chat-scroll.mjs', '--floating-header']);
  await step('chat-context-menu', process.execPath, ['tests/chat/chat-context-menu.mjs']);
  await step('chat-history', process.execPath, ['tests/chat/chat-history.mjs']);
  await step('intelligent-ui-surfaces', process.execPath, ['tests/intelligent-ui/intelligent-ui-surfaces.mjs']);
  await step('chat-send-queue', process.execPath, ['tests/chat/chat-send-queue.mjs']);
  await step('chat-sessions', process.execPath, ['tests/chat/chat-sessions-electron.mjs']);
  await step('client-context', process.execPath, ['tests/chat/client-context-electron.mjs']);
  await step('portal-reliability-ui', process.execPath, ['tests/portal/portal-reliability-ui.mjs']);
  await step('work-callback-questions', process.execPath, ['tests/work/work-electron.mjs', '--work-callback-questions']);
  await step('work-native-ui', process.execPath, ['tests/work/work-electron.mjs']);
  await step('work-task-goals', process.execPath, ['tests/work/work-electron.mjs', '--work-task-goals']);
  await step('work-journey', process.execPath, ['tests/work/work-electron.mjs', '--book-exchange']);
  await step('pi-tool-bridge', process.execPath, ['tests/portal/pi-tool-bridge.mjs']);
  if (process.platform === 'darwin') {
    await npm('work-queue', ['run', 'test:subagent-runtime', '--', '--work-default-directory']);
    await npm('subagent-compaction', ['run', 'test:subagent-runtime', '--', '--compaction-only']);
  }
  await npm('work-fallback', ['run', 'test:work-fallback']);
  await npm('work-disclosure', ['run', 'test:work-disclosure']);
  await npm('subagent-request-budget', ['run', 'test:subagent-request-budget']);
  await npm('work-plugin', ['run', 'test:work-plugin']);
  await npm('work-plugin-journey', ['run', 'test:work-plugin-journey']);
  await step('work-takeover', process.execPath, ['tests/work/work-electron.mjs', '--work-takeover']);
  await npm('work-plugin-install', ['run', 'test:work-plugin-install']);
  await step('plugin-quickstart', process.execPath, ['tests/plugins/plugins-electron.mjs', '--quickstart']);
  await npm('plugin-network', ['run', 'test:plugin-network']);
  await npm('client-lifecycle', ['run', 'test:client-lifecycle']);
  await npm('approval-ui', ['run', 'test:approval-ui']);
  await npm('portal-runtime', ['run', 'test:portal-e2e']);
  await npm('town-sdk', ['run', 'test:town-sdk']);
  await npm('notifications', ['run', 'test:notifications']);
  await npm('desktop-e2e', ['run', 'test:e2e']);
  await npm('town-e2e', ['run', 'test:town-ui']);
  await npm('browser-e2e', ['run', 'test:browser']);
  const failed = report.steps.filter(step => step.status === 'failed');
  if (failed.length) throw new Error(`测试失败：${failed.map(step => step.name).join('、')}，详见 test-results 中对应日志。`);
  report.status = 'passed';
} catch (error) { report.status = 'failed'; report.error = String(error); console.error(String(error)); process.exitCode = 1; }
finally { report.finishedAt = new Date().toISOString(); await persist(); console.log('\n测试报告：test-results/summary.md（结构化结果：summary.json）'); }
