import { execFileSync } from 'node:child_process';
import { lstatSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { parseEnv } from 'node:util';

// Read exactly one private file. Never merge its contents into process.env.
export function webCredentials(environment) {
  if (!['dev', 'pre', 'cn'].includes(environment)) throw Error('Unknown Web environment');
  const ci = process.env.CI || process.env.GITLAB_CI === 'true';
  const file = ci
    ? process.env.WEB_DEPLOY_ENV_FILE
    : join(homedir(), '.config', 'portal-desktop', `web-${environment}.env`);
  if (!file) return {};
  const encrypted = !ci && process.platform === 'win32';
  const stat = lstatSync(encrypted ? file + '.dpapi' : file, { throwIfNoEntry: false });
  if (!stat && !ci) return {};
  if (!stat?.isFile() || (!encrypted && (stat.uid !== process.getuid() || (stat.mode & 0o077) !== 0)))
    throw Error(`Expected a private file owned by the current user (chmod 600): ${file}`);
  const credentials = parseEnv(encrypted
    ? execFileSync('pwsh.exe', ['-NoProfile', '-NonInteractive', '-Command',
        '$s = ConvertTo-SecureString ([Console]::ReadLine()); [Console]::Write([Net.NetworkCredential]::new("", $s).Password)'],
        { input: readFileSync(file + '.dpapi'), encoding: 'utf8', windowsHide: true })
    : readFileSync(file, 'utf8'));
  const prefix = 'WEB_' + environment.toUpperCase() + '_';
  if (!credentials[prefix + 'DEPLOY_TARGET'] || Object.keys(credentials).some(key => !key.startsWith(prefix)))
    throw Error(`Expected a single ${environment} deployment profile with ${prefix}DEPLOY_TARGET`);
  return credentials;
}
