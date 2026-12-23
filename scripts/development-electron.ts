import type { IForgePlugin } from '@electron-forge/shared-types';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { constants, existsSync } from 'node:fs';
import { copyFile, cp, mkdir, mkdtemp, readFile, rename, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';

function hasDevelopmentResources(resources: string) {
  return existsSync(path.join(resources, 'default_app.asar')) &&
    !existsSync(path.join(resources, 'app.asar')) &&
    !existsSync(path.join(resources, 'app'));
}

export function developmentElectron(productName: string, windowsExecutable: string, bundleId: string, macUsage: Record<string, string>): IForgePlugin {
  return {
    name: 'portal-development-electron',
    __isElectronForgePlugin: true,
    init() {},
    async startLogic({ dir = process.cwd(), runAsNode }) {
      const mac = process.platform === 'darwin';
      if (runAsNode || (!mac && process.platform !== 'win32')) return false;

      const require = createRequire(path.join(dir, 'package.json'));
      const electron: string = require('electron');
      const source = mac ? path.resolve(electron, '../../..') : path.dirname(electron);
      const relativeResources = mac ? path.join(`${productName}.app`, 'Contents', 'Resources') : 'resources';
      const icon = path.join(dir, 'resources', 'branding', mac ? 'app.icns' : 'app.ico');
      const cache = path.join(dir, 'out', 'development-electron');
      const relativeExecutable = mac ? path.join(`${productName}.app`, 'Contents', 'MacOS', productName) : `${windowsExecutable}.exe`;
      const key = createHash('sha256')
        .update(JSON.stringify([source, require('electron/package.json').version, process.arch, productName, windowsExecutable, bundleId, mac ? macUsage : undefined]))
        .update(await readFile(icon))
        .update(await readFile(path.join(dir, 'scripts', 'development-electron.ts')))
        .digest('hex').slice(0, 16);
      const destination = path.join(cache, key);
      const executable = path.join(destination, relativeExecutable);
      const hasCachedRuntime = () => existsSync(executable) && hasDevelopmentResources(path.join(destination, relativeResources));
      if (hasCachedRuntime()) return executable;

      await mkdir(cache, { recursive: true });
      if (existsSync(destination)) {
        // An installed app takes precedence over Forge's workspace argument.
        const previous = await mkdtemp(path.join(cache, 'previous-'));
        if (hasCachedRuntime()) return executable;
        await rename(destination, path.join(previous, key)).catch(error => {
          if (error.code !== 'ENOENT') throw error;
        });
      }
      if (!hasDevelopmentResources(path.join(source, mac ? 'Contents/Resources' : 'resources'))) {
        throw new Error('开发环境的 Electron 缺少默认启动资源或包含正式版应用，请重新安装 Electron 依赖。');
      }
      const stage = await mkdtemp(path.join(cache, 'prepare-'));
      try {
        const bundle = mac ? path.join(stage, `${productName}.app`) : stage;
        await cp(source, bundle, { recursive: true, verbatimSymlinks: true, mode: constants.COPYFILE_FICLONE });
        const target = path.join(stage, relativeExecutable);
        await rename(mac ? path.join(bundle, 'Contents', 'MacOS', path.basename(electron)) : path.join(stage, path.basename(electron)), target);
        if (mac) {
          const plist = path.join(bundle, 'Contents', 'Info.plist');
          for (const [field, value] of Object.entries({
            ...macUsage,
            CFBundleName: productName, CFBundleDisplayName: productName, CFBundleExecutable: productName,
            CFBundleIdentifier: `${bundleId}.development`, CFBundleIconFile: 'app.icns',
          })) execFileSync('/usr/bin/plutil', ['-replace', field, '-string', value, plist]);
          await copyFile(icon, path.join(bundle, 'Contents', 'Resources', 'app.icns'));
          // Seal the local bundle, including Electron's linker-signed frameworks.
          execFileSync('/usr/bin/codesign', ['--force', '--deep', '--sign', '-', bundle]);
        } else {
          // Use the same PE resource editor as the pinned Electron Packager.
          const { resedit } = require('@electron/packager/dist/resedit.js');
          await resedit(target, { iconPath: icon, productName, win32Metadata: {
            FileDescription: productName, InternalName: productName, OriginalFilename: relativeExecutable,
          } });
        }
        await rename(stage, destination).catch(async error => {
          // Another Forge process may have published the same finished runtime.
          if (!hasCachedRuntime()) throw error;
        });
        return executable;
      } finally {
        await rm(stage, { recursive: true, force: true });
      }
    },
  };
}
