import { execFileSync } from 'node:child_process';
import { readFileSync, rmSync, readdirSync } from 'node:fs';
import { createInterface } from 'node:readline/promises';
import { parseEnv } from 'node:util';
import { fileURLToPath } from 'node:url';

process.chdir(fileURLToPath(new URL('../', import.meta.url)));
const environment = process.argv[2];
if (!['dev', 'pre', 'cn'].includes(environment))
  throw Error('Choose deploy:web:dev, deploy:web:pre or deploy:web:cn');
const expected = environment.toUpperCase();
const prefix = 'WEB_' + expected + '_';
const config = parseEnv(readFileSync('deploy/web-' + environment + '.env', 'utf8'));
const target = process.env[prefix + 'DEPLOY_TARGET'];
if (environment !== 'cn') {
  config.PORTAL_WEB_PUBLIC_URL = process.env[prefix + 'PUBLIC_URL'];
  config.PORTAL_WEB_CLIENT_ID = process.env[prefix + 'CLIENT_ID'];
}
const site = config.PORTAL_WEB_PUBLIC_URL;
const home = config.WEB_HOME_API_URL;
if (!site || !/^[a-zA-Z0-9_-]+$/.test(config.PORTAL_WEB_CLIENT_ID || '') || !target)
  throw Error('Missing or invalid site, client ID or SSH target for ' + prefix);
const url = new URL(site);
if (
  url.protocol !== 'https:' ||
  site !== url.origin + '/being-web/' ||
  !/^[a-z0-9.-]+$/.test(url.host)
)
  throw Error('Expected an HTTPS Portal site ending in /being-web/');
if (!/^[a-z_][a-z0-9_-]*@[a-z0-9][a-z0-9.-]*$/i.test(target))
  throw Error('Invalid ' + prefix + 'DEPLOY_TARGET');
const town = config.WEB_TOWN_ORIGIN || '未配置';
console.log(`发布到公开站点 ${site}，将替换当前版本。
目标 ${target}，环境 ${expected}，Home ${home}，Town ${town}`);
if (process.env.GITLAB_CI === 'true') {
  if (
    process.env.CI_COMMIT_REF_PROTECTED !== 'true' ||
    !process.env.CI_COMMIT_TAG?.startsWith('web-' + environment + '-') ||
    process.env.CI_ENVIRONMENT_NAME !== 'being-web-' + environment ||
    process.env.CI_JOB_MANUAL !== 'true'
  )
    throw Error('Expected a manually confirmed protected tag for this environment');
} else {
  if (!process.stdin.isTTY) throw Error('Interactive confirmation required');
  const prompt = createInterface({ input: process.stdin, output: process.stdout });
  try {
    if ((await prompt.question(`输入 ${expected} 确认发布，其他输入取消 > `)) !== expected)
      throw Error('已取消发布');
  } finally {
    prompt.close();
  }
}
const env = {
  ...process.env,
  ...config,
  COPYFILE_DISABLE: '1',
};
execFileSync(process.execPath, ['tests/web-prod-login.live.mjs'], { env, stdio: 'inherit' });
execFileSync(process.execPath, ['scripts/build-web-static.mjs'], { env, stdio: 'inherit' });
const dir = 'out/web-static';
for (const name of ['DEPLOY.md', 'being-home-login.md']) rmSync(dir + '/' + name, { force: true });
const files = readdirSync(dir, { recursive: true, withFileTypes: true });
if (
  files.some(
    (f) =>
      f.isSymbolicLink() ||
      f.name.startsWith('.') ||
      /^(proxy|server|attachment-api)\.mjs$|\.map$/.test(f.name),
  )
)
  throw Error('Unexpected deployment file');
const tarOptions = process.platform === 'darwin' ? ['--no-xattrs'] : [];
const archive = execFileSync('tar', [...tarOptions, '-czf', '-', '-C', dir, '.'], {
  env,
  maxBuffer: 256 * 1024 * 1024,
});
const ssh = ['-o', 'StrictHostKeyChecking=yes', '-o', 'ConnectTimeout=15'];
if (process.env.WEB_SSH_SOCKET) ssh.push('-S', process.env.WEB_SSH_SOCKET);
if (process.env.CI) ssh.push('-o', 'BatchMode=yes');
const publish = `set -eu
cd /srv/being-web
umask 022
exec 9>.deploy.lock
flock -n 9
# Verify that the selected machine serves this domain before switching releases.
curl --resolve ${url.hostname}:443:127.0.0.1 --noproxy "*" --max-time 15 -sS -o /dev/null "${site}"
dest=$(mktemp -d releases/web.XXXXXXXX)
tar --no-same-owner -xzf - -C "$dest"
chmod -R a+rX "$dest"
test -s "$dest/index.html" && test -s "$dest/conversation.html" && test -s "$dest/web-config.json" || exit 1
old=$(readlink current || true)
switch() { ln -s "$1" "link.$$"; mv -Tf "link.$$" current; }
switch "$dest"
check() { curl --resolve ${url.hostname}:443:127.0.0.1 --noproxy "*" --max-time 15 -fsS "${site}$1" | cmp - "$dest/$2"; }
if ! check '' index.html || ! check web-config.json web-config.json || ! check conversation.html conversation.html; then
  if [ -n "$old" ]; then switch "$old"; else unlink current; fi
  echo 'Static site check failed, reverted' >&2
  exit 1
fi
echo "Published $dest (previous: $old) at ${site}"`;
execFileSync('ssh', [...ssh, target, publish], {
  input: archive,
  stdio: ['pipe', 'inherit', 'inherit'],
});
