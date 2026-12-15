// Node's JS realpath walks from the drive root, which AppContainer cannot read.
// Resolve the target directly with Windows APIs in the pnpm process only.
if (process.env.HEART_PORTAL_SANDBOX === '1') {
  const fs = require('node:fs');
  for (const key of ['realpath', 'realpathSync']) {
    const native = fs[key].native;
    fs[key] = Object.assign(native, { native });
  }
  require('node:module').syncBuiltinESMExports();
}
