// A shell's interpreter settings can redirect imports or preload code even with
// absolute executable paths. Use the same overrides in the service runners.
export const runtimeOverrides: NodeJS.ProcessEnv = {
  PYTHONHOME: undefined,
  PYTHONPATH: undefined,
  PYTHONEXECUTABLE: undefined,
  PYTHONPLATLIBDIR: undefined,
  PYTHONUSERBASE: undefined,
  __PYVENV_LAUNCHER__: undefined,
  VIRTUAL_ENV: undefined,
  PYTHONNOUSERSITE: '1',
  NODE_OPTIONS: undefined,
  NODE_PATH: undefined,
};

export function managedRuntimeEnvironment(source: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const env = { ...source };
  for (const name of Object.keys(env)) {
    const key = process.platform === 'win32' ? name.toUpperCase() : name;
    if (Object.hasOwn(runtimeOverrides, key)) delete env[name];
  }
  return { ...env, ...runtimeOverrides };
}
