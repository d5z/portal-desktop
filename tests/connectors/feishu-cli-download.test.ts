import { afterEach, expect, it, vi } from 'vitest';
import { installFeishuCli } from '../../desktop/main/home/feishu-cli-install';

const env = vi.hoisted(() => ({ value: 'dev' }));
const download = vi.hoisted(() => vi.fn());
vi.mock('electron', () => ({ app: {} }));
vi.mock('../../desktop/shared/environment', async (original) => ({
  ...(await original<typeof import('../../desktop/shared/environment')>()),
  get ENVIRONMENT() {
    return env.value;
  },
}));
vi.mock('../../desktop/main/kits/download-fetch', () => ({ downloadFetch: download }));

const origin = 'https://d5-town-tokyo.oss-ap-northeast-1.aliyuncs.com';
const prefix = '/dev/desktop/tools/lark-cli/1.0.102/';
const install = () => installFeishuCli('unused', new AbortController().signal, () => {});
const redirect = (target: string) =>
  download.mockImplementationOnce((url: string) =>
    Response.redirect(target + url.split('/').at(-2) + '?signed=test', 302),
  );

afterEach(() => {
  env.value = 'dev';
  download.mockReset();
});

it('uses DEV then the matching Tokyo object and validates its digest', async () => {
  redirect(origin + prefix);
  download.mockResolvedValueOnce(new Response('corrupt'));
  await expect(install()).rejects.toThrow('checksum mismatch');
  expect(download).toHaveBeenCalledTimes(2);
  expect(download.mock.calls[0][0]).toMatch(
    /^https:\/\/dev\.beings\.town\/api\/v1\/desktop\/releases\/lark-cli-1\.0\.102\/assets\/lark-cli-/,
  );
});

it.each([
  'https://github.com' + prefix,
  origin + '/prod/tools/',
  origin + '/dev/tools/lark-cli/1.0.102/',
])('rejects unexpected redirect %s before fetching', async (target) => {
  redirect(target);
  await expect(install()).rejects.toThrow();
  expect(download).toHaveBeenCalledTimes(1);
});

const pre = 'https://d5-being-system-cn.oss-cn-hangzhou.aliyuncs.com';
it('uses the PRE gateway and checks the Hangzhou package digest', async () => {
  env.value = 'pre';
  redirect(pre + '/prod/desktop/tools/lark-cli/1.0.102/');
  download.mockResolvedValueOnce(new Response('corrupt'));
  await expect(install()).rejects.toThrow('checksum mismatch');
  expect(download.mock.calls[0][0]).toContain(
    'https://beings.town/api/v1/desktop/releases/lark-cli-1.0.102/',
  );
  expect(download).toHaveBeenCalledTimes(2);
});

it.each([origin + prefix, pre + '/prod/tools/lark-cli/1.0.102/'])(
  'blocks PRE redirect to %s',
  async (target) => {
    env.value = 'pre';
    redirect(target);
    await expect(install()).rejects.toThrow();
    expect(download).toHaveBeenCalledTimes(1);
  },
);

it('keeps the CN source unchanged', async () => {
  env.value = 'cn';
  download.mockResolvedValueOnce(new Response('corrupt'));
  await expect(install()).rejects.toThrow('checksum mismatch');
  expect(download.mock.calls[0][0]).toContain(
    'https://github.com/larksuite/cli/releases/download/v1.0.102/',
  );
});
