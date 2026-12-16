// AppContainer can open the workspace but cannot query the drive root or
// expand the final handle through its parents. Portal supplies a canonical root.
if (process.env.HEART_PORTAL_SANDBOX === '1') {
  const fs = require('node:fs');
  const path = require('node:path');
  const { callbackify } = require('node:util');
  const root = process.env.HEART_PORTAL_WORKSPACE;
  const native = fs.realpathSync.native;

  function resolveProjectPath(file, options) {
    try {
      return native(file, options);
    } catch (error) {
      if (error.code !== 'EPERM' || typeof file !== 'string') throw error;
      const full = path.resolve(file);
      const relative = path.relative(path.toNamespacedPath(root), path.toNamespacedPath(full));
      if (relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative))
        throw error;
      // Confirm each component in the grant and never treat a link as its target.
      let current = root;
      for (const part of relative.split(path.sep)) {
        current = path.join(current, part);
        if (fs.lstatSync(current).isSymbolicLink()) throw error;
      }
      return full;
    }
  }

  const resolveAsync = async (file, options) => resolveProjectPath(file, options);
  fs.realpathSync = resolveProjectPath;
  fs.realpathSync.native = resolveProjectPath;
  fs.realpath = callbackify(resolveAsync);
  fs.realpath.native = fs.realpath;
  fs.promises.realpath = resolveAsync;
  require('node:module').syncBuiltinESMExports();
}
