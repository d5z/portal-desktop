import { spawn } from 'node:child_process';
import { createWriteStream } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { finished } from 'node:stream/promises';
import os from 'node:os';
import path from 'node:path';
import { backgroundCoverage } from '../tests/support/desktop.mjs';
import { isolatedPortalEnv } from '../tests/support/portal-env.mjs';
import { portalSource, requirePortalSource } from './portal-source.mjs';

const flags = new Set(process.argv.slice(2));
if ([...flags].some(flag => !['--reuse-package', '--help'].includes(flag))) throw new Error('支持的参数：--reuse-package、--help');
if (flags.has('--help')) {
  console.log('npm run test:all [-- --reuse-package]\n默认验证 TypeScript、JS 单元测试、Rust 测试，构建 Portal/客户端，再执行桌面与 Town E2E。--reuse-package 跳过构建，测试现有安装包。');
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
    // Build failures invalidate downstream fixtures. Independent test failures
    // must still collect the remaining checks, then fail the overall run.
    if (['typecheck', 'build-portal', 'package'].includes(name)) throw new Error(message);
    console.error(message);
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
  await npm('chat-hooks-lint', ['run', 'lint:chat-hooks']);
  await npm('chat-hooks', ['run', 'test:chat-hooks']);
  // Native Windows unit tests exercise the bundled Portal from resources/.
  // Build it before Vitest; a clean CI checkout has no generated binary yet.
  if (!flags.has('--reuse-package')) await npm('build-portal', ['run', 'build:portal']);
  if (process.platform === 'win32') {
    await step('sandbox-cancellation-native', process.execPath, ['tests/windows-sandbox-cancellation-native.mjs']);
    await npm('portal-permissions-native', ['run', 'test:portal-permissions']);
  }
  await npm('unit', ['test', '--', '--reporter=default', '--reporter=junit', '--outputFile.junit=test-results/unit.xml']);
  await npm('menu-keyboard', ['run', 'test:menu-keyboard']);
  await npm('taskbar-icons', ['run', 'test:taskbar-icons']);
  await npm('update-progress', ['run', 'test:update-progress']);
  await step('update-recovery-electron', process.execPath, ['tests/update-recovery-electron.mjs']);
  await npm('town-names', ['run', 'test:town-names']);
  await npm('seed-garden', ['run', 'test:seed-garden']);
  await step('home-library-ui', process.execPath, ['tests/home-library-ui.mjs']);
  await step('home-file-formats', process.execPath, ['tests/home-file-formats.mjs']);
  await step('being-files-ui', process.execPath, ['tests/being-files-ui.mjs']);
  await step('home-files-electron', process.execPath, ['tests/home-files-electron.mjs']);
  await step('html-preview-electron', process.execPath, ['tests/html-preview-electron.mjs']);
  await step('preview-browser-split', process.execPath, ['tests/preview-browser-split.mjs']);
  await npm('sbs-refresh', ['run', 'test:sbs-refresh']);
  await npm('recent-history', ['run', 'test:recent-history']);
  await npm('chat-history-recovery', ['run', 'test:chat-history-recovery']);
  await npm('chat-history-target', ['run', 'test:chat-history-target']);
  await npm('chat-scene-loading', ['run', 'test:chat-scene-loading']);
  await npm('chat-render-performance', ['run', 'test:chat-render-performance']);
  await npm('settings-navigation', ['run', 'test:settings-navigation']);
  await step('connectors-network', process.execPath, ['tests/connectors-network-electron.mjs']);
  await step('connectors-navigation', process.execPath, ['tests/connectors-navigation.mjs']);
  await step('connectors-local-kit', process.execPath, ['tests/connectors-local-kit.mjs']);
  await step('connectors-credentials', process.execPath, ['tests/connectors-credentials.mjs']);
  await step('workspace-motion', process.execPath, ['tests/workspace-motion.mjs']);
  await step('panel-layout-performance', process.execPath, ['tests/panel-layout-performance.mjs']);
  await step('chat-resize-performance', process.execPath, ['tests/chat-resize-performance.mjs']);
  await step('being-panel-retention', process.execPath, ['tests/being-panel-retention.mjs']);
  // Some engine tests share process-level environment variables; serialize Rust tests.
  const rustArgs = ['test', '--locked', '-p', 'heart-portal', '--', '--test-threads=1'];
  // The fixture home is empty; cargo and rustup keep their toolchain and registry in the real one.
  await step('portal-rust', 'cargo', rustArgs, source, isolatedPortalEnv({ HEART_PORTAL_RUNTIME_DIR: path.resolve('resources/portal-runtime'),
    CARGO_HOME: process.env.CARGO_HOME || path.join(os.homedir(), '.cargo'), RUSTUP_HOME: process.env.RUSTUP_HOME || path.join(os.homedir(), '.rustup') }));
  if (!flags.has('--reuse-package')) {
    await npm('package', ['run', 'package']);
  }
  await step('packaged-resources', process.execPath, ['tests/packaged-resources.mjs']);
  await npm('packaged-runtime', ['run', 'test:packaged-runtime']);
  await step('home-viewer-packaged', process.execPath, ['tests/home-viewer-electron.mjs', '--packaged']);
  await npm('model-catalog', ['run', 'test:model-catalog']);
  await npm('chat-react', ['run', 'test:chat-react']);
  await npm('chat-surface-interaction', ['run', 'test:chat-surface-interaction']);
  await npm('town-feed-layout', ['run', 'test:town-feed-layout']);
  await npm('attachments-ui', ['run', 'test:attachments-ui']);
  await npm('chat-scroll', ['run', 'test:chat-scroll']);
  await step('chat-scroll-floating-header', process.execPath, ['tests/chat-scroll.mjs', '--floating-header']);
  await npm('chat-context-menu', ['run', 'test:chat-context-menu']);
  await npm('chat-history', ['run', 'test:chat-history']);
  await npm('intelligent-ui-surfaces', ['run', 'test:intelligent-ui-surfaces']);
  await npm('chat-send-queue', ['run', 'test:chat-send-queue']);
  await npm('chat-sessions', ['run', 'test:chat-sessions']);
  await npm('client-context', ['run', 'test:client-context']);
  await npm('client-lifecycle', ['run', 'test:client-lifecycle']);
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
