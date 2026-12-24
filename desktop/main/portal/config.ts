import { workRunGroupLimit } from '../../shared/work/executor';
import type { Settings } from '../../shared/types';

export const taskRuntimeHint =
  'In the desktop task environment, use python3 or python, node and pnpm directly via portal_exec when available. Respect project environments and lockfiles. Bundled Python includes numpy, pandas, PIL, docx, pptx, openpyxl, xlsxwriter, lxml and pypdf. Use these offline before installing anything. For a first Office or data import, set timeout_secs to 120. Reopen generated files to check the result.';

// Exact matches for migration only. Never send these retired defaults to a model.
const retiredWindowsPrefix =
  taskRuntimeHint +
  ' In the offline Windows sandbox, use the approved project directory and system installation folders, not user profile or drive-wide searches. For native builds, prefer the host-native build tools and check that the selected toolset contains the project dependencies.';

export const legacyTaskRuntimeHints = [
  retiredWindowsPrefix +
    ' If MSBuild FileTracker cannot initialize, retry a full rebuild with /p:TrackFileAccess=false for that invocation only. In PowerShell propagate the native exit code with exit $LASTEXITCODE and verify the output.',
  retiredWindowsPrefix +
    ' Before native builds, use Get-PortalEnvironment in the sandbox PowerShell. Read its JSON directly. On a requested full native MSBuild rebuild, use the compatible NativeMSBuildFullRebuildOptions from that result from the first build. Prefer an installed MSBuild matching the host architecture. Keep incremental tracking settings unchanged. Propagate the native exit code and verify fresh outputs.',
];

export function portalConfig(settings: Settings): string {
  // JSON string escaping is compatible with TOML basic strings, including Windows paths.
  return `name = ${JSON.stringify(settings.portalName)}\nworkspace = ${JSON.stringify(settings.workspace)}\nbind = "127.0.0.1:9100"\nkits_enabled = ${settings.kitsEnabled}\n\n[tools]\nexec = ${settings.allowExec}\nfile = true\nscreenshot = false\nweb_fetch = true\nsearch = true\ncustom_tools_enabled = ${settings.kitsEnabled}\n\n[subagent]\nenabled = true\nauto_install = true\ninherit_model = true\nmax_concurrent = ${workRunGroupLimit}\nappend_system_prompt = ${JSON.stringify(taskRuntimeHint)}\n\n[security]\npermission_mode = "supervised"\nexec_allowlist = []\nmax_file_size = 10485760\n`;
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
    'supervised',
  ];
}
