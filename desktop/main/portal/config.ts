import path from 'node:path';
import os from 'node:os';
import { ENVIRONMENT, HEART_PROXY_ENV } from '../../shared/environment';
import { workRunGroupLimit } from '../../shared/work/executor';
import type { Settings } from '../../shared/types';
import { permissionMode } from '../../shared/security';

// Exact value previously written by Desktop, used only to migrate managed configurations.
export const legacyTaskRuntimeHint =
  'In the desktop task environment, use python3 or python, node and pnpm directly via portal_exec when available. Respect project environments and lockfiles. Bundled Python includes numpy, pandas, PIL, docx, pptx, openpyxl, xlsxwriter, lxml and pypdf. Use these offline before installing anything. For a first Office or data import, set timeout_secs to 120. Reopen generated files to check the result.';

export function defaultKitDirectory(home = os.homedir()) {
  return path.join(home, ENVIRONMENT === 'cn' ? '.heart-portal-cn' : '.heart-portal', 'kits');
}

export function portalClientEnvironment(directory: string) {
  return {
    HEART_PORTAL_CLIENT_FILE: path.join(directory, '.portal-client.json'),
    HEART_PORTAL_MODEL_ENV: HEART_PROXY_ENV,
    HEART_PORTAL_DEFAULT_KITS_DIR: defaultKitDirectory(),
  };
}

export function portalConfig(settings: Settings): string {
  // JSON string escaping is compatible with TOML basic strings, including Windows paths.
  return `name = ${JSON.stringify(settings.portalName)}\nworkspace = ${JSON.stringify(settings.workspace)}\nbind = "127.0.0.1:9100"\nkits_enabled = ${settings.kitsEnabled}\n\n[tools]\nexec = ${settings.allowExec}\nfile = true\nscreenshot = true\nweb_fetch = true\nsearch = true\ncustom_tools_enabled = ${settings.kitsEnabled}\n\n[subagent]\nenabled = true\nauto_install = true\ninherit_model = true\nmax_concurrent = ${workRunGroupLimit}\n\n[security]\npermission_mode = ${JSON.stringify(permissionMode(settings.permissionMode))}\nexec_allowlist = []\nmax_file_size = 10485760\n`;
}

export function portalArguments(config: string, settings: Settings): string[] {
  // Managed desktop settings override legacy TOMLs without rewriting them.
  return [
    '--config',
    config,
    '--name',
    settings.portalName,
    '--exec-enabled',
    String(settings.allowExec),
    '--kits-enabled',
    String(settings.kitsEnabled),
    '--permission-mode',
    permissionMode(settings.permissionMode),
  ];
}
