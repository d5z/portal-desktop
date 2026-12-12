import { expect, it } from 'vitest';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { readPortalSample, readPortalReady, portalSampleState } from '../../desktop/main/portal/status';
import { portalStatus, portalDisplayName } from '../../desktop/renderer/portal/status';
import type { Snapshot } from '../../desktop/shared/types';

it('uses the matching running identity and distinguishes unknown identity from saved configuration', () => {
  const snapshot = {settings: {endpoint: 'https://being/a', portalName: 'configured'}, portal: {phase: 'connected', beingEndpoint: 'https://being/a', portalName: 'running'}} as Snapshot;
  expect(portalDisplayName(snapshot)).toBe('running');
  expect(portalDisplayName({...snapshot, portal: {...snapshot.portal, phase: 'error'}})).toBe('running');
  expect(portalDisplayName({...snapshot, portal: {...snapshot.portal, beingEndpoint: 'https://being/b'}})).toContain('名称待确认');
  expect(portalDisplayName({...snapshot, portal: {...snapshot.portal, portalName: undefined}})).toContain('名称待确认');
  expect(portalDisplayName({...snapshot, portal: {...snapshot.portal, phase: 'stopped'}})).toBe('configured');
});

it('does not present local readiness as a confirmed cloud connection', () => {
  const local = {...portalSampleState(null, true), logs: [], beingEndpoint: 'https://being/a'};
  const settings = {endpoint: local.beingEndpoint} as Snapshot['settings'];
  expect(portalStatus({settings, portal: local})).toMatchObject({label: '云端连接未确认', tone: 'pending'});
  expect(portalStatus({settings, portal: {...local, phase: 'connected'}})).toMatchObject({label: '已连接', tone: 'healthy'});
  for (const beingEndpoint of [undefined, 'https://being/b']) {
    expect(portalStatus({settings, portal: {...local, phase: 'connected', beingEndpoint}})).toMatchObject({label: '云端连接未确认', tone: 'pending'});
  }
  expect(portalStatus({settings, portal: {...local, phase: 'error', message: '连接凭据已失效'}})).toMatchObject({label: '运行异常', tone: 'error'});
});

it('rejects stale, oversized and unrelated runtime status', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'portal-status-'));
  const file = path.join(dir, 'status.json');
  const sample = { schema: 1, pid: 123, nonce: 'current-launch', boot_id: 'boot', sequence: 1, state: 'connected', updated_at_ms: Date.now() };
  try {
    await writeFile(file, JSON.stringify(sample));
    expect(await readPortalSample(file, 123, 'current-launch')).toMatchObject(sample);
    for (const patch of [{ nonce: 'old-launch' }, { pid: 456 }, { schema: 2 }, { sequence: -1 }, { updated_at_ms: Date.now() - 180_000 }, { updated_at_ms: Date.now() + 60_000 }, { state: 'pretend-connected' }]) {
      await writeFile(file, JSON.stringify({ ...sample, ...patch }));
      expect(await readPortalSample(file, 123, 'current-launch')).toBeNull();
    }
    await writeFile(file, ' '.repeat(8193));
    expect(await readPortalSample(file, 123, 'current-launch')).toBeNull();
  } finally { await rm(dir, { recursive: true, force: true }); }
});

it('reads upstream state changes and readiness only for the current PID and launch nonce', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'portal-native-status-'));
  const file = path.join(dir, 'status.json');
  try {
    await writeFile(file, JSON.stringify({ pid: 123, nonce: 'launch', state: 'connected' }));
    expect(await readPortalSample(file, 123, 'launch')).toMatchObject({ native: true, state: 'connected' });
    expect(await readPortalSample(file, 124, 'launch')).toBeNull();
    expect(await readPortalSample(file, 123, 'previous')).toBeNull();
    await writeFile(file, JSON.stringify({ pid: 123, nonce: 'launch', state: 'handshake_rejected' }));
    expect(portalSampleState(await readPortalSample(file, 123, 'launch'))).toMatchObject({
      phase: 'error', message: expect.stringContaining('Relay 拒绝了 Portal 握手'),
    });
    await writeFile(file, JSON.stringify({ pid: 123, nonce: 'launch', state: 'retrying' }));
    expect(portalSampleState(await readPortalSample(file, 123, 'launch'))).toMatchObject({ phase: 'reconnecting' });
    await writeFile(file, JSON.stringify({ pid: 123, nonce: 'launch', version: '0.8.2' }));
    expect(await readPortalReady(file, 123, 'launch')).toBe(true);
    expect(await readPortalReady(file, 123, 'previous')).toBe(false);
    await writeFile(file, '{"pid":123');
    expect(await readPortalSample(file, 123, 'launch')).toBeNull();
    expect(await readPortalReady(file, 123, 'launch')).toBe(false);
  } finally { await rm(dir, { recursive: true, force: true }); }
});
