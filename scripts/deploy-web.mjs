import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, rmSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { parseEnv } from 'node:util';
import { fileURLToPath } from 'node:url';
import { webCredentials } from './web-deploy-profile.mjs';

process.chdir(fileURLToPath(new URL('../', import.meta.url)));
const environments = ['dev', 'pre', 'cn'];
const selection = process.argv[2];
const all = selection === 'all';
if (!all && !environments.includes(selection))
  throw Error('Usage: pnpm run deploy:web <dev|pre|cn|all> [--check]');
const checkOnly = process.argv[3] === '--check';
if (process.argv.length > (checkOnly ? 4 : 3))
  throw Error('Only --check is supported. No release was started.');
const gitlab = process.env.GITLAB_CI === 'true';
const sites = (all ? environments : [selection]).map(readSite);

function readSite(environment) {
  const expected = environment.toUpperCase();
  const prefix = 'WEB_' + expected + '_';
  const config = parseEnv(readFileSync('deploy/web-' + environment + '.env', 'utf8'));
  const site = config.PORTAL_WEB_PUBLIC_URL;
  const home = config.WEB_HOME_API_URL;
  if (config.WEB_DEPLOY_ENV !== environment || config.PORTAL_WEB_CLIENT_ID !== 'being-web-' + environment)
    throw Error(`Environment or client ID mismatch in deploy/web-${environment}.env`);
  const url = new URL(site);
  if (
    url.protocol !== 'https:' ||
    site !== url.origin + '/being-web/' ||
    !/^[a-z0-9.-]+$/.test(url.host)
  )
    throw Error('Expected an HTTPS Portal site ending in /being-web/');
  const profile = {
    mode: 'static',
    environment,
    portalBase: site,
    clientId: config.PORTAL_WEB_CLIENT_ID,
    homeApi: home,
    accountBase: config.BEING_HOME_BASE_URL,
    issuer: config.WEB_OAUTH_ISSUER,
    townOrigin: config.WEB_TOWN_ORIGIN || null,
    apiBase: (config.WEB_STATIC_API_BASE || '').replace(/\/+$/, ''),
  };
  return { environment, expected, prefix, config, url, site, profile };
}

function verifyConfig({ profile, expected }, actual, source) {
  const mismatched = Object.keys(profile).filter((key) => actual?.[key] !== profile[key]);
  if (mismatched.length)
    throw Error(`${source} does not match ${expected}: ${mismatched.join(', ')}`);
}

// Check a public site without credentials, a login request or a build.
async function checkSite(deployment) {
  const { site, url, profile, expected } = deployment;
  for (const path of ['', 'conversation.html', 'web-config.json']) {
    const response = await fetch(new URL(path, url), {
      method: path === 'web-config.json' ? 'GET' : 'HEAD',
      cache: 'no-store',
      redirect: 'manual',
      signal: AbortSignal.timeout(15000),
    });
    if (response.status !== 200) throw Error(`${site}${path} HTTP ${response.status}`);
    if (path === 'web-config.json') verifyConfig(deployment, await response.json(), 'Public web-config.json');
    else if (!response.headers.get('content-type')?.startsWith('text/html'))
      throw Error(`Expected HTML at ${site}${path}`);
  }
  console.log(`${expected} 站点与配置匹配，${site}，Home ${profile.homeApi}，客户端 ${profile.clientId}`);
}

function planRelease(deployment) {
  const { environment, prefix, site, profile, config } = deployment;
  if (gitlab) {
    if (
      process.env.CI_COMMIT_REF_PROTECTED !== 'true' ||
      !new RegExp(`^web-${environment}-[A-Za-z0-9][A-Za-z0-9._-]*$`).test(process.env.CI_COMMIT_TAG) ||
      process.env.CI_ENVIRONMENT_NAME !== 'being-web-' + environment ||
      (process.env.CI_ENVIRONMENT_URL && process.env.CI_ENVIRONMENT_URL !== site) ||
      process.env.CI_JOB_MANUAL !== 'true'
    )
      throw Error('Expected a manually confirmed protected tag for this environment');
  } else if (process.env.CI) {
    throw Error('Unrecognized deployment CI');
  }
  const credentials = webCredentials(environment);
  const target = credentials[prefix + 'DEPLOY_TARGET'] ?? process.env[prefix + 'DEPLOY_TARGET'];
  if (!target || !/^[a-z_][a-z0-9_-]*@[a-z0-9][a-z0-9.-]*$/i.test(target))
    throw Error(`Set ${prefix}DEPLOY_TARGET to user@host in the private ${environment} profile`);
  // Older profiles may repeat the public URL and client ID. Never let overrides mix sites.
  for (const [key, value] of [['PUBLIC_URL', site], ['CLIENT_ID', profile.clientId], ['DEPLOY_TARGET', target]]) {
    for (const source of [credentials, process.env]) {
      const configured = source[prefix + key];
      if (configured !== undefined && configured !== value) throw Error('Conflicting ' + prefix + key);
    }
  }
  const inherited = { ...process.env };
  for (const key of Object.keys(inherited))
    if (/^WEB_((DEV|PRE|CN)_|SSH_|DEPLOY_ENV_FILE$)/.test(key)) delete inherited[key];
  return {
    ...deployment,
    target,
    password: credentials[prefix + 'SSH_PASSWORD'],
    sshEnv: inherited,
    env: { ...inherited, ...config, COPYFILE_DISABLE: '1' },
  };
}

async function confirmRelease(plans) {
  for (const { expected, target, site, profile } of plans) {
    console.log(`${expected} → ${site}，客户端 ${profile.clientId}，Home ${profile.homeApi}，Town ${profile.townOrigin || '未配置'}`);
    if (!gitlab) console.log('SSH 目标', target);
  }
  if (gitlab) return;
  const expected = plans.map((plan) => plan.expected).join(' ');
  if (!process.stdin.isTTY) throw Error('Interactive confirmation required');
  const prompt = createInterface({ input: process.stdin, output: process.stdout });
  try {
    if ((await prompt.question(`将替换以上站点的当前版本，输入 ${expected} 确认发布，其他输入取消 > `)) !== expected)
      throw Error('已取消发布');
  } finally {
    prompt.close();
  }
}

function buildArchive(plan) {
  const { environment, env, password } = plan;
  execFileSync(process.execPath, ['scripts/build-web-static.mjs'], { env, stdio: 'inherit' });
  const dir = 'out/web-static-' + environment;
  verifyConfig(plan, JSON.parse(readFileSync(dir + '/web-config.json', 'utf8')), 'Built web-config.json');
  for (const name of ['DEPLOY.md', 'being-home-login.md']) rmSync(dir + '/' + name, { force: true });
  const files = readdirSync(dir, { recursive: true, withFileTypes: true });
  if (
    files.some(
      (f) =>
        f.isSymbolicLink() ||
        f.name.startsWith('.') ||
        /^(proxy|server|attachment-api)\.mjs$|\.env(\.|$)|\.(map|pem|key)$/i.test(f.name) ||
        (password && f.isFile() && readFileSync(join(f.parentPath, f.name)).includes(password)),
    )
  )
    throw Error('Unexpected deployment file or local SSH credential in static assets');
  const tarOptions = process.platform === 'darwin' ? ['--no-xattrs'] : [];
  return execFileSync('tar', [...tarOptions, '-czf', '-', '-C', dir, '.'], {
    env,
    maxBuffer: 256 * 1024 * 1024,
  });
}

async function publishSite({ environment, url, site, target, password, sshEnv }, archive) {
  const ssh = ['-o', 'StrictHostKeyChecking=yes', '-o', 'ConnectTimeout=15'];
  if (!gitlab && process.env.WEB_SSH_SOCKET) ssh.push('-S', process.env.WEB_SSH_SOCKET);
  else if (password) {
    if (gitlab) sshEnv.WEB_DEPLOY_ENV_FILE = process.env.WEB_DEPLOY_ENV_FILE;
    ssh.push('-o', 'PreferredAuthentications=publickey,password', '-o', 'NumberOfPasswordPrompts=1');
    sshEnv.SSH_ASKPASS = fileURLToPath(new URL('./web-ssh-askpass.mjs', import.meta.url)).replaceAll('\\', '/');
    sshEnv.SSH_ASKPASS_REQUIRE = 'force';
    sshEnv.WEB_SSH_PROFILE = environment;
    sshEnv.WEB_SSH_TARGET = target;
  } else if (gitlab) ssh.push('-o', 'BatchMode=yes');
  const sshBin = process.platform === 'win32' ? join(process.env.ProgramFiles, 'Git/usr/bin/ssh.exe') : 'ssh';
  if (environment === 'cn') {
    // Shanghai serves a directory directly. Loopback gets the maintenance page.
    ssh.push('-p', '22222', target);
    const run = (command, input) => execFileSync(sshBin, [...ssh, command], {
      env: sshEnv, input, stdio: ['pipe', 'pipe', 'inherit'],
    });
    const files = ['', 'conversation.html', 'web-config.json', 'manifest.webmanifest', 'favicon.ico'];
    const download = async path => {
      const response = await fetch(new URL(path, site), {
        redirect: 'error', cache: 'no-store', signal: AbortSignal.timeout(15000),
      });
      if (!response.ok) throw Error(`CN ${path} HTTP ${response.status}`);
      return Buffer.from(await response.arrayBuffer());
    };
    const hash = data => createHash('sha256').update(data).digest('hex');
    const previous = hash(await download(''));
    const script = readFileSync('scripts/publish-web-cn.sh', 'utf8').replaceAll('\r', '');
    const sudo = password ? 'sudo -k -S -p ""' : 'sudo -n';
    const execute = (args, data) => run(`${sudo} sh -c '${script.replaceAll("'", "'\\''")}' sh ${args}`,
      password ? Buffer.concat([Buffer.from(password + '\n'), data]) : data);
    const backup = execute(previous, archive).toString().trim();
    if (!/^web\.[a-zA-Z0-9]+$/.test(backup)) throw Error('Unexpected CN backup name');
    console.log('CN previous release:', backup);
    const index = readFileSync('out/web-static-cn/index.html');
    try {
      for (const path of files) {
        if (!(await download(path)).equals(readFileSync('out/web-static-cn/' + (path || 'index.html'))))
          throw Error('CN published file mismatch: ' + (path || 'index.html'));
      }
    } catch (error) {
      execute(hash(index) + ' ' + backup, Buffer.alloc(0));
      console.error('CN release reverted');
      throw error;
    }
    console.log('Published', site);
    return;
  }
  const publish = `set -eu
cd /srv/being-web
umask 022
test -w . || { echo 'Deployment user needs write access to /srv/being-web' >&2; exit 1; }
exec 9>.deploy.lock
flock -n 9
# Verify that the selected machine serves this domain before switching releases.
curl --resolve ${url.hostname}:443:127.0.0.1 --noproxy "*" --max-time 15 -sS -o /dev/null "${site}"
mkdir -p releases
dest=$(mktemp -d releases/web.XXXXXXXX)
tar --no-same-owner -xzf - -C "$dest"
chmod -R a+rX "$dest"
required="index.html conversation.html web-config.json manifest.webmanifest favicon.ico"
for file in $required; do test -s "$dest/$file"; done
old=$(readlink current || true)
switch() { ln -s "$1" "link.$$"; mv -Tf "link.$$" current; }
switch "$dest"
for file in $required; do
  path=$file
  if [ "$file" = index.html ]; then path=''; fi
  if curl --resolve ${url.hostname}:443:127.0.0.1 --noproxy "*" --max-time 15 -fsS "${site}$path" | cmp - "$dest/$file"; then
    continue
  fi
  if [ -n "$old" ]; then switch "$old"; else unlink current; fi
  echo "Static site check failed for $file, reverted" >&2
  exit 1
done
echo "Published $dest (previous: $old) at ${site}"`;
  execFileSync(sshBin, [...ssh, target, publish], {
    env: sshEnv,
    input: archive,
    stdio: ['pipe', 'inherit', 'inherit'],
  });
}

if (checkOnly) {
  for (const deployment of sites) {
    try {
      await checkSite(deployment);
    } catch (error) {
      console.error(`[${deployment.expected}] ${error.message}`);
      process.exitCode = 1;
    }
  }
} else {
  if (all && (gitlab || process.env.CI || process.env.WEB_SSH_SOCKET))
    throw Error('Batch deployment requires local confirmation and a separate SSH connection per site');
  const plans = sites.map(planRelease);
  if (all && new Set(plans.map(({ target }) => target.split('@')[1])).size !== plans.length)
    throw Error('DEV, PRE and CN must have distinct deployment hosts');
  await confirmRelease(plans);

  // Finish all preflights and builds before switching the first site.
  for (const { env, expected } of plans) {
    console.log(`[${expected}] 检查登录入口`);
    execFileSync(process.execPath, ['tests/web-prod-login.live.mjs'], { env, stdio: 'inherit' });
  }
  const archives = plans.map(buildArchive);
  for (const [index, plan] of plans.entries()) {
    console.log(`[${plan.expected}] 开始发布`);
    await publishSite(plan, archives[index]);
    if (all) await checkSite(plan);
  }
}
