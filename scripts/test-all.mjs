import { spawn } from 'node:child_process';
import { createWriteStream } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import { finished } from 'node:stream/promises';
import path from 'node:path';
import { buildRelease } from './release-tag.mjs';
import { backgroundCoverage } from '../tests/support/desktop.mjs';
import { portalSource, requirePortalSource } from './portal-source.mjs';

const flags = new Set(process.argv.slice(2));
if ([...flags].some(flag => !['--reuse-package', '--help'].includes(flag))) throw new Error('支持的参数：--reuse-package、--help');
if (flags.has('--help')) {
  console.log('pnpm run test:all [--reuse-package]\n默认构建 RC 测试包并执行桌面与 Town E2E，同时验证正式包和 RC 包的服务与界面。--reuse-package 复用包含 Town 的测试包。');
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
const pnpm = (name, args = [], env = process.env) => {
  if (!process.env.npm_execpath) throw new Error('请通过 pnpm run test:all 启动。');
  return step(name, process.execPath, [process.env.npm_execpath, ...args], process.cwd(), env);
};
try {
  await persist();
  await requirePortalSource();
  await pnpm('typecheck', ['run', 'typecheck']);
  await pnpm('styles-lint', ['run', 'lint:styles']);
  await step('style-architecture', process.execPath, ['scripts/check-styles.mjs']);
  await pnpm('client-format', ['run', 'format:check']);
  await pnpm('web-styles-ui', ['run', 'test:web-styles']);
  await pnpm('client-lint', ['run', 'lint:code']);
  await step('chat-hooks', process.execPath, ['tests/chat/chat-hooks.mjs']);
  // Build the bundled Portal and renderer assets once, before native Vitest and browser fixtures.
  if (flags.has('--reuse-package')) await step('prepare-desktop', process.execPath, ['scripts/prepare-desktop.mjs']);
  else {
    // Only the test package needs Town. A stable CI tag would override the preview tag.
    const release = buildRelease();
    await pnpm('package', ['run', 'package'], {
      ...process.env,
      CI_COMMIT_TAG: undefined,
      PORTAL_DESKTOP_GITHUB_MIGRATION: undefined,
      PORTAL_DESKTOP_RELEASE_TAG: release.channel === 'stable' ? `v${release.base}-rc.1` : release.tag,
    });
  }
  await step('desktop-environments', process.execPath, ['tests/app/desktop-environments-electron.mjs']);
  if (process.platform === 'win32') {
    await pnpm('subagent-windows-restart', ['run', 'test:subagent-runtime', '--windows-restart']);
    await step('sandbox-cancellation-native', process.execPath, ['tests/windows/windows-sandbox-cancellation-native.mjs']);
    await step('portal-permissions-native', process.execPath, ['tests/portal/portal-permissions-native.mjs']);
  }
  await pnpm('unit', ['test', '--reporter=default', '--reporter=junit', '--outputFile.junit=test-results/unit.xml']);
  await step('menu-keyboard', process.execPath, ['tests/ui/menu-keyboard.mjs']);
  await step('taskbar-icons', process.execPath, ['tests/windows/taskbar-icons-native.mjs']);
  await step('update-progress', process.execPath, ['tests/updates/update-progress.mjs']);
  await step('update-recovery-electron', process.execPath, ['tests/updates/update-recovery-electron.mjs']);
  await step('town-names', process.execPath, ['tests/town/town-names.mjs']);
  await step('seed-garden', process.execPath, ['tests/town/seed-garden.mjs']);
  await step('home-library-ui', process.execPath, ['tests/home/home-library-ui.mjs']);
  await step('home-file-formats', process.execPath, ['tests/home/home-file-formats.mjs']);
  await step('being-files-ui', process.execPath, ['tests/attachments/being-files-ui.mjs']);
  await step('home-files-electron', process.execPath, ['tests/home/home-files-electron.mjs']);
  await step('html-preview-electron', process.execPath, ['tests/preview/html-preview-electron.mjs']);
  await step('local-file-preview-electron', process.execPath, ['tests/preview/local-file-preview-electron.mjs']);
  await step('preview-browser-split', process.execPath, ['tests/preview/preview-browser-split.mjs']);
  await step('sbs-refresh', process.execPath, ['tests/chat/sbs-refresh.mjs']);
  await step('recent-history', process.execPath, ['tests/chat/recent-chat-history-ui.mjs']);
  await step('history-cache', process.execPath, ['tests/chat/history-cache.mjs']);
  await step('web-image-persistence', process.execPath, ['tests/attachments/web-image-persistence.mjs']);
  await step('chat-history-recovery', process.execPath, ['tests/chat/chat-history-recovery.mjs']);
  await step('chat-history-empty', process.execPath, ['tests/chat/chat-history-empty.mjs']);
  await step('chat-history-window', process.execPath, ['tests/chat/chat-history-window.mjs']);
  await step('chat-payload-memory', process.execPath, ['tests/chat/chat-payload-memory.mjs']);
  await step('chat-history-target', process.execPath, ['tests/chat/chat-history-target.mjs']);
  await step('chat-scene-loading', process.execPath, ['tests/chat/chat-scene-loading.mjs']);
  await step('chat-streaming-text', process.execPath, ['tests/chat/chat-streaming-text.mjs']);
  await step('chat-render-performance', process.execPath, ['tests/chat/chat-render-performance.mjs']);
  await step('chat-lazy-resources', process.execPath, ['tests/chat/chat-lazy-resources.mjs']);
  await step('settings-navigation', process.execPath, ['tests/app/settings-navigation.mjs']);
  await step('logs-and-cache', process.execPath, ['tests/app/logs-electron.mjs']);
  await step('plugin-settings-navigation', process.execPath, ['tests/plugins/plugin-settings-navigation.mjs']);
  await step('connectors-network', process.execPath, ['tests/connectors/connectors-network-electron.mjs']);
  await step('connector-workspace-electron', process.execPath, ['tests/connectors/connector-workspace-electron.mjs']);
  await step('connectors-navigation', process.execPath, ['tests/connectors/connectors-navigation.mjs']);
  await step('feishu-tools', process.execPath, ['tests/connectors/feishu-tools.mjs']);
  await step('feishu-registration', process.execPath, ['tests/connectors/feishu-registration.mjs']);
  await step('connectors-local-kit', process.execPath, ['tests/connectors/connectors-local-kit.mjs']);
  await step('connectors-credentials', process.execPath, ['tests/connectors/connectors-credentials.mjs']);
  await step('workspace-motion', process.execPath, ['tests/app/workspace-motion.mjs']);
  await step('panel-layout-performance', process.execPath, ['tests/ui/panel-layout-performance.mjs']);
  await step('chat-resize-performance', process.execPath, ['tests/chat/chat-resize-performance.mjs']);
  await step('being-panel-retention', process.execPath, ['tests/chat/being-panel-retention.mjs']);
  // Some engine tests share process-level environment variables; serialize Rust tests.
  const rustArgs = ['test', '--locked', '-p', 'heart-portal', '--', '--test-threads=1'];
  await step('portal-rust', 'cargo', rustArgs, source, { ...process.env, HEART_PORTAL_RUNTIME_DIR: path.resolve('resources/portal-runtime') });
  await step('desktop-languages', process.execPath, ['tests/app/language-electron.mjs']);
  await step('desktop-history-migration', process.execPath, ['tests/chat/desktop-history-migration.mjs']);
  await step('desktop-stream', process.execPath, ['tests/chat/desktop-stream-electron.mjs']);
  await step('packaged-resources', process.execPath, ['tests/updates/packaged-resources.mjs']);
  if (process.platform === 'darwin') await step('skydive', process.execPath, ['tests/app/skydive-electron.mjs']);
  await step('packaged-runtime', process.execPath, ['tests/updates/packaged-runtime.mjs']);
  await step('home-viewer-packaged', process.execPath, ['tests/home/home-viewer-electron.mjs', '--packaged']);
  await step('home-privacy', process.execPath, ['tests/home/privacy-electron.mjs']);
  await step('model-catalog', process.execPath, ['tests/app/model-catalog-ui.mjs']);
  await step('subagent-models', process.execPath, ['tests/subagent/subagent-model-ui.mjs']);
  await step('being-model-network', process.execPath, ['tests/app/being-model-network-electron.mjs']);
  await step('being-model-history', process.execPath, ['tests/app/being-model-history-electron.mjs']);
  await step('chat-react', process.execPath, ['tests/chat/chat-react.mjs']);
  await step('chat-layout', process.execPath, ['tests/chat/chat-layout.mjs']);
  await step('chat-message-flow', process.execPath, ['tests/chat/chat-message-flow.mjs']);
  await step('chat-media-layout', process.execPath, ['tests/attachments/chat-media-layout.mjs']);
  await step('work-card-flow', process.execPath, ['tests/chat/work-card-flow.mjs']);
  await step('chat-surface-interaction', process.execPath, ['tests/chat/chat-surface-interaction.mjs']);
  await step('town-restore', process.execPath, ['tests/town/town-restore-electron.mjs']);
  await step('town-feed-layout', process.execPath, ['tests/town/town-feed-layout.mjs']);
  await step('attachments-ui', process.execPath, ['tests/attachments/attachments-electron.mjs']);
  await step('attachment-input', process.execPath, ['tests/attachments/attachment-input-electron.mjs']);
  await step('chat-attachment-handoff', process.execPath, ['tests/chat/attachment-handoff-electron.mjs']);
  await step('attachment-recovery', process.execPath, ['tests/attachments/attachment-recovery-electron.mjs']);
  await step('attachment-fallback', process.execPath, ['tests/attachments/attachment-fallback-electron.mjs']);
  await step('chat-scroll', process.execPath, ['tests/chat/chat-scroll.mjs']);
  await step('chat-preview-scroll', process.execPath, ['tests/chat/chat-preview-scroll.mjs']);
  await step('chat-scroll-floating-header', process.execPath, ['tests/chat/chat-scroll.mjs', '--floating-header']);
  await step('chat-context-menu', process.execPath, ['tests/chat/chat-context-menu.mjs']);
  await step('chat-history', process.execPath, ['tests/chat/chat-history.mjs']);
  await step('intelligent-ui-chat', process.execPath, ['tests/intelligent-ui/intelligent-ui-chat.mjs']);
  await step('intelligent-ui-surfaces', process.execPath, ['tests/intelligent-ui/intelligent-ui-surfaces.mjs']);
  await step('chat-send-queue', process.execPath, ['tests/chat/chat-send-queue.mjs']);
  await step('chat-queue-recovery', process.execPath, ['tests/chat/chat-queue-recovery.mjs']);
  await step('chat-post', process.execPath, ['tests/chat/chat-post-electron.mjs']);
  await step('history-stop', process.execPath, ['tests/chat/chat-sessions-electron.mjs', '--history-stop']);
  await step('composer-drafts', process.execPath, ['tests/chat/chat-sessions-electron.mjs', '--composer-drafts']);
  await step('web-drafts', process.execPath, ['tests/web-drafts.mjs']);
  await step('send-retry', process.execPath, ['tests/chat/chat-sessions-electron.mjs', '--send-retry']);
  await step('send-errors', process.execPath, ['tests/chat/chat-sessions-electron.mjs', '--send-errors']);
  await step('history-refresh', process.execPath, ['tests/chat/chat-sessions-electron.mjs', '--history-refresh']);
  await step('delivery-versions', process.execPath, ['tests/chat/chat-sessions-electron.mjs', '--delivery-versions']);
  await step('home-history-cold', process.execPath, ['tests/chat/home-history-cold.mjs']);
  await step('web-chat-recovery', process.execPath, ['tests/web-chat-recovery.mjs']);
  await step('chat-sessions', process.execPath, ['tests/chat/chat-sessions-electron.mjs']);
  await step('desktop-image-previews', process.execPath, ['tests/chat/chat-sessions-electron.mjs', '--image-previews']);
  await step('work-session-visibility', process.execPath, ['tests/chat/chat-sessions-electron.mjs', '--work-session-visibility']);
  await step('client-context', process.execPath, ['tests/chat/client-context-electron.mjs']);
  await step('portal-reliability-ui', process.execPath, ['tests/portal/portal-reliability-ui.mjs']);
  await step('work-callback-questions', process.execPath, ['tests/work/work-electron.mjs', '--work-callback-questions']);
  await step('workspace-chat', process.execPath, ['tests/work/work-electron.mjs', '--workspace-chat']);
  await step('message-layout', process.execPath, ['tests/work/work-electron.mjs', '--message-layout']);
  await step('work-native-ui', process.execPath, ['tests/work/work-electron.mjs']);
  await step('work-wait-checks', process.execPath, ['tests/work/work-electron.mjs', '--work-wait-checks']);
  await step('work-input-review', process.execPath, ['tests/work/work-electron.mjs', '--work-input-review']);
  await step('work-item-lifecycle', process.execPath, ['tests/work/work-electron.mjs', '--work-item-lifecycle']);
  await step('work-review-drafts', process.execPath, ['tests/work/work-electron.mjs', '--work-review-drafts']);
  await step('work-agent-catalog', process.execPath, ['tests/work/work-electron.mjs', '--work-agent-catalog']);
  await step('work-history-imports', process.execPath, ['tests/work/work-electron.mjs', '--work-history-imports']);
  await step('work-codex-approvals', process.execPath, ['tests/work/work-electron.mjs', '--work-codex-approvals']);
  await step('work-default-directory', process.execPath, ['tests/work/work-electron.mjs', '--work-default-directory']);
  await step('work-artifact-source', process.execPath, ['tests/work/work-electron.mjs', '--work-artifact-source']);
  await step('work-results', process.execPath, ['tests/work/work-electron.mjs', '--work-results']);
  await step('work-file-links', process.execPath, ['tests/work/work-electron.mjs', '--work-file-links']);
  await step('work-layout', process.execPath, ['tests/work/work-electron.mjs', '--work-layout']);
  await step('work-languages', process.execPath, ['tests/work/work-electron.mjs', '--work-i18n']);
  await step('work-task-goals', process.execPath, ['tests/work/work-electron.mjs', '--work-task-goals']);
  await step('work-subagent-models', process.execPath, ['tests/work/work-electron.mjs', '--work-subagent-models']);
  await step('work-journey', process.execPath, ['tests/work/work-electron.mjs', '--book-exchange']);
  await step('pi-tool-bridge', process.execPath, ['tests/portal/pi-tool-bridge.mjs']);
  if (process.platform === 'darwin') {
    await step('subagent-model-profiles', 'cargo', [
      'test', '--locked', '-p', 'heart-portal', 'parallel_profiles_and_model_changes_use_private_pi_workers', '--', '--ignored',
    ], source, { ...process.env, PORTAL_TEST_RUNTIME: path.resolve('resources/portal-runtime') });
    await pnpm('work-queue', ['run', 'test:subagent-runtime', '--work-default-directory']);
    await pnpm('subagent-runtime', ['run', 'test:subagent-runtime']);
  }
  await step('work-fallback', process.execPath, ['tests/work/work-electron.mjs', '--work-fallback']);
  await step('work-disclosure', process.execPath, ['tests/work/work-disclosure-electron.mjs']);
  await step('subagent-request-budget', process.execPath, ['tests/subagent/subagent-request-budget-electron.mjs']);
  await step('work-plugin', process.execPath, ['tests/work/work-electron.mjs', '--work-plugin']);
  await step('work-plugin-journey', process.execPath, ['tests/work/work-electron.mjs', '--work-plugin-journey']);
  await step('work-takeover', process.execPath, ['tests/work/work-electron.mjs', '--work-takeover']);
  await step('work-plugin-install', process.execPath, ['tests/work/work-plugin-install-electron.mjs']);
  await step('plugin-quickstart', process.execPath, ['tests/plugins/plugins-electron.mjs', '--quickstart']);
  await step('plugin-network', process.execPath, ['tests/plugins/plugin-network-electron.mjs']);
  await step('client-lifecycle', process.execPath, ['tests/app/client-lifecycle.mjs']);
  await step('approval-ui', process.execPath, ['tests/chat/approval-dialog-electron.mjs']);
  await step('portal-runtime', process.execPath, ['tests/portal/portal-runtime-e2e.mjs']);
  await step('town-sdk', process.execPath, ['tests/town/town-sdk.mjs']);
  await step('notifications', process.execPath, ['tests/app/notifications-electron.mjs']);
  await step('desktop-e2e', process.execPath, ['tests/app/electron-smoke.mjs']);
  await step('town-e2e', process.execPath, ['tests/town/town-ui.mjs']);
  await step('browser-e2e', process.execPath, ['tests/app/browser-e2e.mjs']);
  const failed = report.steps.filter(step => step.status === 'failed');
  if (failed.length) throw new Error(`测试失败：${failed.map(step => step.name).join('、')}，详见 test-results 中对应日志。`);
  report.status = 'passed';
} catch (error) { report.status = 'failed'; report.error = String(error); console.error(String(error)); process.exitCode = 1; }
finally { report.finishedAt = new Date().toISOString(); await persist(); console.log('\n测试报告：test-results/summary.md（结构化结果：summary.json）'); }
