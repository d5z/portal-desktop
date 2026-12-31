import type { UserConfigFnPromise } from 'vite';
import { afterEach, expect, it, vi } from 'vitest';

// Exercise the Web build definitions without generating preview assets.
vi.mock('node:fs/promises', () => ({
  mkdir: vi.fn(),
  cp: vi.fn(),
  readFile: async () => '{}',
  writeFile: vi.fn(),
}));
vi.mock('../scripts/prepare-file-previews.mjs', () => ({
  prepareFilePreviews: async () => ({ metafile: { inputs: {} } }),
}));
vi.mock('../scripts/third-party-licenses.mjs', () => ({ writeThirdPartyLicenses: vi.fn() }));

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.resetModules();
});

it.each([
  ['cn', undefined, 'cn'],
  ['pre', 'https://dev.beings.town/being-home/', 'pre'],
  ['dev', undefined, 'dev'],
  [undefined, 'https://dev.beings.town/being-home/', 'dev'],
  [undefined, undefined, 'pre'],
])(
  'selects shared chat rules for Web deployment %s and Home %s',
  async (deployment, home, expected) => {
    vi.stubEnv('WEB_DEPLOY_ENV', deployment);
    vi.stubEnv('BEING_HOME_BASE_URL', home);
    const { default: config } = await vi.importActual<{ default: UserConfigFnPromise }>(
      '../vite.web.config.mjs',
    );
    const { define } = await config({ command: 'build', mode: 'production' });
    for (const [name, value] of Object.entries(define!)) vi.stubGlobal(name, JSON.parse(value));
    vi.resetModules();
    const { ENVIRONMENT, TOWN_ENABLED, HEART_MODELS_ENABLED } =
      await import('../desktop/shared/environment');
    expect(ENVIRONMENT).toBe(expected);
    expect(TOWN_ENABLED).toBe(expected !== 'cn');
    expect(HEART_MODELS_ENABLED).toBe(true);
    if (expected !== 'cn') return;
    const { connectorInstallReply, connectorReplyText } =
      await import('../desktop/shared/chat/connectors');
    const { composerGuide } =
      await import('../desktop/renderer/chat/services/composer-command-context');
    const releaseId = '12345678-1234-1234-1234-123456789abc';
    const link = '/#kit-connector/' + releaseId;
    expect(connectorInstallReply('https://api.meetbeing.cn' + link)).toEqual({
      kind: 'connect',
      releaseId,
    });
    expect(connectorInstallReply('https://home.beings.town' + link)).toBeUndefined();
    expect(connectorReplyText('https://api.meetbeing.cn' + link)).toBe('');
    expect(composerGuide('/doc test', false)).not.toContain('beings.town');
  },
);
