import { EventEmitter } from 'node:events';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, assert, expect, it, vi } from 'vitest';
import { DesktopNotifications } from '../../desktop/main/app/notifications';
import { AppModel } from '../../desktop/renderer/app/models/app';
import type { DesktopAPI } from '../../desktop/shared/types';
import type { NotificationSettings, NotificationTarget } from '../../desktop/shared/host/system';

const directories: string[] = [];
afterEach(async () => { await Promise.all(directories.splice(0).map(dir => rm(dir, { recursive: true, force: true }))); });
async function fixture() {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'town-notifications-'));
  directories.push(directory);
  const created: (EventEmitter & { show: ReturnType<typeof vi.fn>; close: ReturnType<typeof vi.fn> })[] = [];
  const options = { supported: vi.fn(() => true), focused: vi.fn(() => false), now: vi.fn(() => 10000), open: vi.fn(),
    create: vi.fn(() => {
      const item = Object.assign(new EventEmitter(), { show: vi.fn(), close: vi.fn() });
      created.push(item); return item;
    }) };
  const service = new DesktopNotifications(directory, options);
  await service.load(); service.reset(1);
  return { directory, service, options, created };
}
it('persists independent preferences before Being pairing, validates patches and preserves disabled categories', async () => {
  const { service, directory, options } = await fixture();
  expect(service.state.preferences).toEqual({ enabled: false, mail: false, firesides: false, bonfire: false, scenes: false });
  await service.save({ enabled: true, mail: true, firesides: false });
  await service.save({ enabled: false });
  const restored = new DesktopNotifications(directory, options); await restored.load();
  expect(restored.state.preferences).toMatchObject({ enabled: false, firesides: false, mail: true });
  for (const invalid of [null, [], { enabled: 'yes' }, { arbitrary: true }]) await expect(service.save(invalid)).rejects.toThrow();
  const saved = JSON.parse(await readFile(path.join(directory, 'notifications.json'), 'utf8'));
  expect(saved).toEqual(restored.state.preferences);
});
it('falls back to disabled notifications on a corrupt settings file', async () => {
  const { directory, options } = await fixture();
  await writeFile(path.join(directory, 'notifications.json'), '{broken');
  const restored = new DesktopNotifications(directory, options); await restored.load();
  expect(restored.state.preferences.enabled).toBe(false);
  expect(restored.state.message).toContain('读取失败');
  await restored.save({ enabled: true });
  expect(restored.state.message).not.toContain('读取失败');
});
it('respects master/category switches, foreground focus and system support', async () => {
  const { service, options, created } = await fixture();
  service.receive({ channel: 'mail' }); expect(created).toHaveLength(0);
  await service.save({ enabled: true });
  service.receive({ channel: 'mail' });
  service.receive({ channel: 'firesides', firesideId: '10' });
  service.receive({ channel: 'bonfire' }); expect(created).toHaveLength(0);
  await service.save({ mail: true });
  options.focused.mockReturnValue(true);
  service.receive({ channel: 'mail' }); expect(created).toHaveLength(0);
  options.focused.mockReturnValue(false); options.supported.mockReturnValue(false);
  service.receive({ channel: 'mail' }); expect(created).toHaveLength(0);
  options.supported.mockReturnValue(true);
  service.receive({ channel: 'mail' }); expect(created).toHaveLength(1);
});
it('bounds bursts, routes clicks to a fireside, and invalidates notifications on identity changes or disabling', async () => {
  const { service, options, created } = await fixture();
  await service.save({ enabled: true, mail: true, firesides: true });
  const target = { channel: 'firesides' as const, firesideId: '10' };
  service.receive(target); service.receive(target);
  expect(created).toHaveLength(1);
  created[0].emit('click'); expect(options.open).toHaveBeenCalledWith(target);
  options.open.mockClear(); options.now.mockReturnValue(16000);
  service.receive(target); service.reset(2); created[1].emit('click');
  expect(options.open).not.toHaveBeenCalled(); expect(created[1].close).toHaveBeenCalled();
  service.receive(target); await service.save({ firesides: false }); created[2].emit('click');
  expect(options.open).not.toHaveBeenCalled();
  for (let i = 0; i < 30; i++) { options.now.mockReturnValue(30000 + i * 6000); service.receive({ channel: 'mail' }); }
  expect(created.filter(item => !item.close.mock.calls.length)).toHaveLength(20);
});
it('allows foreground test notifications and handles native failures without throwing on live messages', async () => {
  const { service, options, created } = await fixture();
  expect(() => service.test()).toThrow('开启');
  await service.save({ enabled: true, mail: true }); options.focused.mockReturnValue(true);
  service.test(); expect(created[0].show).toHaveBeenCalled();
  created[0].emit('failed'); expect(service.state.message).toContain('系统未能显示');
  options.focused.mockReturnValue(false); options.create.mockImplementation(() => { throw new Error('OS failed'); });
  expect(() => service.receive({ channel: 'mail' })).not.toThrow();
});
it.each(['enabled', 'mail', 'firesides', 'bonfire', 'scenes'] as const)('keeps the %s switch checked during a slow save and blocks duplicate writes', async key => {
  let finish!: (settings: NotificationSettings) => void;
  const notifications = vi.fn(() => new Promise<NotificationSettings>(resolve => { finish = resolve; }));
  const model = new AppModel({ notifications } as unknown as DesktopAPI);
  model.notificationSettings = { supported: true, message: '',
    preferences: { enabled: key !== 'enabled', mail: false, firesides: false, bonfire: false, scenes: false } };
  const saving = model.changeNotifications({ [key]: true });
  expect(model.notificationSettings.preferences[key]).toBe(true);
  expect(model.notificationsBusy).toBe(true);
  await model.changeNotifications({ [key]: false });
  expect(notifications).toHaveBeenCalledTimes(1);
  const saved = { ...model.notificationSettings, message: 'saved' };
  finish(saved);
  await saving;
  expect(model.notificationSettings).toEqual(saved);
  expect(model.notificationsBusy).toBe(false);
});
it('restores the saved notification settings and shows an error if persistence fails', async () => {
  let fail!: (error: Error) => void;
  const model = new AppModel({ notifications: () => new Promise<NotificationSettings>((_, reject) => { fail = reject; }) } as unknown as DesktopAPI);
  const previous = { supported: true, message: '', preferences: { enabled: true, mail: true, firesides: false, bonfire: false, scenes: false } };
  model.notificationSettings = previous;
  const saving = model.changeNotifications({ mail: false });
  expect(model.notificationSettings.preferences.mail).toBe(false);
  fail(new Error('通知设置保存失败'));
  await saving;
  expect(model.notificationSettings).toEqual(previous);
  expect(model.notificationsError).toContain('通知设置保存失败');
  expect(model.notificationsBusy).toBe(false);
});
it('opens pending notifications after initialization, choosing the inbox instead of the last sent-mail tab', async () => {
  let target: NotificationTarget | null = { channel: 'mail' };
  const model = new AppModel({ appearance: async () => 'light',
    snapshot: async () => ({ settings: { hasToken: false }, portal: {} }),
    takeNotificationTarget: async () => { const value = target; target = null; return value; },
  } as unknown as DesktopAPI);
  assert.isDefined(model.town);
  const show = vi.spyOn(model.town, 'show').mockImplementation(() => {});
  model.town.tabs.mail = 'sent'; model.clientSettingsOpen = true;
  await model.initialize();
  expect(model.view).toBe('mail'); expect(model.town.tabs.mail).toBe('inbox');
  expect(model.clientSettingsOpen).toBe(false);
  target = { channel: 'firesides', firesideId: '42' };
  model.town.ringSearch = 'another room';
  await model.initialize(); expect(show).toHaveBeenLastCalledWith('firesides', undefined);
  expect(model.town.selectedRing).toBe('42');
  expect(model.town.ringSearch).toBe('');
});

it('notifies once on scene completion, excludes restored history and failures, and separates simultaneous scenes', async () => {
  const { service, options, created } = await fixture();
  await service.save({enabled:true, scenes:true});
  const endpoint='https://example.test/alice';
  service.receiveSceneActivity(endpoint,{old:'done'});
  expect(created).toHaveLength(0);
  service.receiveSceneActivity(endpoint,{a:'working',b:'replying',c:'thinking'});
  service.receiveSceneActivity(endpoint,{a:'done',b:'done',c:'error'});
  service.receiveSceneActivity(endpoint,{a:'done',b:'done',c:'error'});
  expect(created).toHaveLength(2);
  expect(options.create).toHaveBeenCalledWith({title:'对话完成',body:'对话已处理完成，点击查看回复。'});
  created[0].emit('click');
  expect(options.open).toHaveBeenCalledWith({channel:'scenes',sceneId:'a',endpoint});
  service.receiveSceneActivity(endpoint,{c:'thinking'});
  service.receiveSceneActivity('https://example.test/bob',{c:'done'});
  expect(created).toHaveLength(2);
});
it('does not replay scene notifications after foreground completion or enabling the switch', async () => {
  const {service, options, created}=await fixture();
  const endpoint='https://example.test/alice';
  service.receiveSceneActivity(endpoint,{a:'replying'});
  service.receiveSceneActivity(endpoint,{a:'done'});
  await service.save({enabled:true,scenes:true});
  service.receiveSceneActivity(endpoint,{a:'done'});
  expect(created).toHaveLength(0);
  options.focused.mockReturnValue(true);
  service.receiveSceneActivity(endpoint,{a:'replying'});
  service.receiveSceneActivity(endpoint,{a:'done'});
  options.focused.mockReturnValue(false);
  service.receiveSceneActivity(endpoint,{a:'done'});
  expect(created).toHaveLength(0);
  service.receiveSceneActivity(endpoint,{a:'replying'});
  service.receiveSceneActivity(endpoint,{a:'done'});
  expect(created).toHaveLength(1);
  await service.save({scenes:false});
  created[0].emit('click');
  expect(options.open).not.toHaveBeenCalled();
});
it('opens the completed scene when its notification is clicked', async () => {
  const endpoint='https://example.test/alice';
  const model=new AppModel({appearance:async()=> 'light', snapshot:async()=>({settings:{hasToken:false,endpoint},portal:{}}),
    takeNotificationTarget:async()=>({channel:'scenes',endpoint,sceneId:'finished'})} as unknown as DesktopAPI);
  const select=vi.spyOn(model,'changeChatSession').mockResolvedValue();
  await model.initialize();
  expect(select).toHaveBeenCalledWith('select','finished');
  expect(model.view).toBe('chat');
});
it.each(['all', 'current'] as const)('forwards completion before marking the viewed scene read in %s history', async scope => {
  const notifySceneActivity = vi.fn(async () => {});
  const model = new AppModel({ notifySceneActivity } as unknown as DesktopAPI);
  model.snapshot = { settings: { endpoint: 'https://example.test/alice' }, chatScene: { scene_id: 'a' } } as any;
  model.setChatHistoryScope(scope);
  model.setChatSceneActivity({ a: 'replying', b: 'replying' });
  model.setChatSceneActivity({ a: 'done', b: 'done' });
  expect(notifySceneActivity).toHaveBeenLastCalledWith('https://example.test/alice', { a: 'done', b: 'done' });
  expect(model.chatSceneActivity).toEqual({ b: 'done' });
});
it('does not suppress a second completed turn in the same scene within five seconds', async()=>{
  const {service,created}=await fixture();
  await service.save({enabled:true,scenes:true});
  for(let i=0;i<2;i++){
    service.receiveSceneActivity('endpoint',{a:'replying'});
    service.receiveSceneActivity('endpoint',{a:'done'});
  }
  expect(created).toHaveLength(2);
});
it('does not treat cancelling a queued message as a new completed reply',async()=>{
  const {service,created}=await fixture();
  await service.save({enabled:true,scenes:true});
  service.receiveSceneActivity('endpoint',{a:'done'});
  service.receiveSceneActivity('endpoint',{a:'queued'});
  service.receiveSceneActivity('endpoint',{a:'done'});
  expect(created).toHaveLength(0);
});
it('retains an observed reply through reconnection without notifying historical recovery',async()=>{
  const {service,created}=await fixture();
  await service.save({enabled:true,scenes:true});
  service.receiveSceneActivity('endpoint',{a:'replying'});
  service.receiveSceneActivity('endpoint',{a:'reconnecting',old:'reconnecting'});
  service.receiveSceneActivity('endpoint',{a:'done',old:'done'});
  expect(created).toHaveLength(1);
});
it('clears observed work when notification identity changes',async()=>{
  const {service,created}=await fixture();
  await service.save({enabled:true,scenes:true});
  service.receiveSceneActivity('endpoint',{a:'replying'});
  service.reset(2);
  service.receiveSceneActivity('endpoint',{a:'done'});
  expect(created).toHaveLength(0);
});
