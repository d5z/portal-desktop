import { spawn } from 'node:child_process';
import type { Settings } from '../../shared/types';
import type { SubagentSetup } from '../../shared/subagent/tasks';
import { t } from '../locales/subagent';
import { windowsEnvironment, windowsExecutable } from '../platform/windows';

/** Run the legacy Portal installer. Secrets travel only through stdin. */
export function runSubagentInstaller(config: string, settings: Settings, input: SubagentSetup) {
  return new Promise<void>((resolve, reject) => {
    const child = spawn(settings.portalBinary, ['--config', config, 'subagent-setup'], {
      shell: false,
      windowsHide: true,
      detached: process.platform !== 'win32',
      env: windowsEnvironment(
        process.env,
        ...(settings.portalEnvironmentPath ? [{ PATH: settings.portalEnvironmentPath }] : []),
      ),
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let output = '',
      tooLarge = false;
    const stop = () => {
      if (!child.pid) {
        child.kill();
        return;
      }
      if (process.platform === 'win32') {
        const killer = spawn(
          windowsExecutable('taskkill'),
          ['/PID', String(child.pid), '/T', '/F'],
          { windowsHide: true, stdio: 'ignore' },
        );
        killer.on('error', () => child.kill());
      } else {
        try {
          process.kill(-child.pid, 'SIGTERM');
        } catch {
          child.kill();
        }
      }
    };
    child.stdout.setEncoding('utf8');
    const timer = setTimeout(() => {
      stop();
      reject(new Error(t('installTimeout')));
    }, 180000);
    child.stdout.on('data', (chunk) => {
      if (output.length + chunk.length > 1024 * 1024) {
        tooLarge = true;
        stop();
        return;
      }
      output += chunk.toString();
    });
    // Never expose installer/config errors that could contain credentials.
    child.stderr.resume();
    child.stdin.on('error', () => {});
    child.on('error', () => {
      clearTimeout(timer);
      reject(new Error(t('installLaunchFailed')));
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      try {
        const line = output
          .split(/\r?\n/)
          .find((line) => line.startsWith('DESKTOP_SUBAGENT_RESULT='));
        if (code !== 0 || tooLarge || !line) throw new Error();
        const response = JSON.parse(line.slice('DESKTOP_SUBAGENT_RESULT='.length));
        if (response.isError) throw new Error();
        const result = JSON.parse(response.content[0].text);
        if (!result.pi_installed || result.install_error || result.ok !== true) throw new Error();
        resolve();
      } catch {
        reject(new Error(t('installFailed')));
      }
    });
    const { api_key, ...model } = input;
    child.stdin.end(
      JSON.stringify({ ...model, ...(api_key.trim() ? { api_key: api_key.trim() } : {}) }),
    );
  });
}
