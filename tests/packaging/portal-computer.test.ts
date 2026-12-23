import { checkPortalCapabilities } from '../../scripts/portal-capabilities.mjs';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { expect, it } from 'vitest';

it.skipIf(process.platform !== 'darwin')('restricts the integrated Portal desktop driver to a trusted client parent', ({ skip }) => {
  const executable = path.resolve('resources/heart-portal');
  const hint = 'Run pnpm run build:portal to build resources/heart-portal with --desktop-computer.';
  if (!existsSync(executable)) skip(hint);
  checkPortalCapabilities(executable);
  const run = spawnSync(executable, ['--desktop-computer'], {
    encoding: 'utf8', timeout: 15_000,
    input: [
      { id: 1, operation: 'computer.status', input: {} },
      { id: 2, operation: 'computer.observe', input: { app: 'town.beings.portal-computer-fixture' } },
      { id: 3, operation: 'computer.click', input: { snapshot_id: 'untrusted', element: 1 } },
    ].map(request => JSON.stringify(request) + '\n').join(''),
  });
  expect(run.error).toBeUndefined();
  expect(run.status, run.stderr).toBe(0);
  const responses = run.stdout.trim().split('\n').map(line => JSON.parse(line));
  expect(responses).toHaveLength(3);
  expect(responses[0]).toMatchObject({ id: 1, result: {
    platform: 'darwin', protocolVersion: 1, accessibility: expect.any(Boolean),
    screenRecording: expect.any(Boolean), authorizedHost: false,
  } });
  expect(responses[1]).toMatchObject({ id: 2, error: { code: 'permission_denied' } });
  expect(responses[2]).toMatchObject({ id: 3, error: { code: 'permission_denied' } });
  const electron = path.resolve('node_modules/electron/dist/Electron.app/Contents/MacOS/Electron');
  const environment = { ...process.env };
  delete environment.ELECTRON_RUN_AS_NODE;
  const connected = execFileSync(electron, ['tests/packaging/portal-computer-electron.cjs'], {
    env: environment, encoding: 'utf8', timeout: 20_000,
  });
  expect(connected).toContain('PORTAL_COMPUTER_RESULT=');
}, 40_000);

it('keeps the distribution notices identical', () => {
  expect(readFileSync('NOTICE', 'utf8')).toBe(readFileSync('plugins/sdk/NOTICE', 'utf8'));
});
