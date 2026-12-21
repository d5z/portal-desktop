import { execFileSync } from 'node:child_process';
import { rmSync, readdirSync, writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline/promises';
import { fileURLToPath } from 'node:url';

process.chdir(fileURLToPath(new URL('../', import.meta.url)));
const site = 'https://www.meetbeing.com/being-web/';
const environment = process.argv[2];
if (!['dev', 'prod'].includes(environment)) throw Error('Choose deploy:web:dev or deploy:web:prod');
const dev = environment === 'dev';
const home = dev ? 'https://dev.beings.town/being-home/' : 'https://home.beings.town/';
const town = dev ? 'https://dev.beings.town' : 'https://beings.town';
console.log(`发布到公开站点 ${site}，将替换当前版本。
接口环境 ${environment.toUpperCase()}，Home ${home}，Town ${town}`);
if (process.env.GITLAB_CI === 'true') {
  if (
    process.env.CI_COMMIT_REF_PROTECTED !== 'true' ||
    !process.env.CI_COMMIT_TAG?.startsWith('web-' + environment + '-') ||
    process.env.CI_ENVIRONMENT_NAME !== 'tokyo-' + environment ||
    process.env.CI_JOB_MANUAL !== 'true'
  ) throw Error('Expected a manually confirmed protected tag for this environment');
} else {
  if (!process.stdin.isTTY) throw Error('Interactive confirmation required');
  const prompt = createInterface({ input: process.stdin, output: process.stdout });
  const expected = dev ? 'DEV' : 'PROD';
  try {
    if ((await prompt.question(`输入 ${expected} 确认发布，其他输入取消 > `)) !== expected)
      throw Error('已取消发布');
  } finally {
    prompt.close();
  }
}
const target = process.env.WEB_DEPLOY_TARGET || 'xulele@8.216.84.190';
if (!/^[a-z_][a-z0-9_-]*@[a-z0-9][a-z0-9.-]*$/i.test(target))
  throw Error('Invalid WEB_DEPLOY_TARGET');
const env = {
  ...process.env,
  WEB_STATIC_API_BASE: '',
  WEB_DIRECT_PORTAL: '1',
  PORTAL_WEB_PUBLIC_URL: site,
  BEING_HOME_BASE_URL: home,
  WEB_TOWN_ORIGIN: town,
  PORTAL_WEB_CLIENT_ID: dev ? 'being-portal-web-dev' : process.env.PORTAL_WEB_CLIENT_ID || '',
  COPYFILE_DISABLE: '1',
};
execFileSync(process.execPath, ['scripts/build-web-static.mjs'], { env, stdio: 'inherit' });
const dir = 'out/web-static';
for (const name of ['DEPLOY.md', 'being-home-login.md']) rmSync(dir + '/' + name, { force: true });
const marker = dir + '/dev-environment';
if (dev) writeFileSync(marker, 'dev\n');
else rmSync(marker, { force: true });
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
dest=$(mktemp -d releases/web.XXXXXXXX)
tar --no-same-owner -xzf - -C "$dest"
chmod -R a+rX "$dest"
test -s "$dest/index.html" && test -s "$dest/conversation.html" && test -s "$dest/web-config.json" || exit 1
old=$(readlink current || true)
switch() { ln -s "$1" "link.$$"; mv -Tf "link.$$" current; }
switch "$dest"
check() { curl --resolve www.meetbeing.com:443:127.0.0.1 --max-time 15 -fsS "${site}$1" | cmp - "$dest/$2"; }
callback=$(curl --resolve www.meetbeing.com:443:127.0.0.1 --max-time 15 -sS -o /dev/null -w '%{redirect_url}' '${site}auth/callback?probe=1' || true)
if [ "$callback" != "${home}portal/auth/callback?probe=1" ] || ! check '' index.html || ! check web-config.json web-config.json || ! check conversation.html conversation.html; then
  if [ -n "$old" ]; then switch "$old"; else unlink current; fi
  echo 'Static site check failed, reverted' >&2
  exit 1
fi
echo "Published $dest (previous: $old) at ${site}"`;
execFileSync('ssh', [...ssh, target, publish], {
  input: archive,
  stdio: ['pipe', 'inherit', 'inherit'],
});
