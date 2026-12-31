import { afterEach, expect, it, vi } from 'vitest';
import { installFeishuCli } from '../../desktop/main/home/feishu-cli-install';

const environment = vi.hoisted(() => ({ value: 'dev' }));
const download = vi.hoisted(() => vi.fn());
vi.mock('electron', () => ({ app: {} }));
vi.mock('../../desktop/shared/environment', async (original) => ({
  ...(await original<typeof import('../../desktop/shared/environment')>()),
  get ENVIRONMENT() {
    return environment.value;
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
  environment.value = 'dev';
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

it.each(['pre', 'cn'])('keeps GitHub as the source in %s', async (name) => {
  environment.value = name;
  download.mockResolvedValueOnce(new Response('corrupt'));
  await expect(install()).rejects.toThrow('checksum mismatch');
  expect(download.mock.calls[0][0]).toMatch(
    /^https:\/\/github\.com\/larksuite\/cli\/releases\/download\/v1\.0\.102\/lark-cli-/,
  );
});
