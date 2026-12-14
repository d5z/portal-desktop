import { defineConfig, normalizePath, type Plugin } from 'vite';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import react from '@vitejs/plugin-react';
import { useDevHome } from './scripts/home-environment.mjs';
import { viteLicenses } from './scripts/third-party-licenses.mjs';
// These published packages reference a client.js.map that is absent from their tarballs.
function dshClientSourceMaps(): Plugin {
  const clients = new Set(['renderer', 'settings', 'settings-plugins'].map(name =>
    normalizePath(path.resolve(`node_modules/@deepseek-ai/dsh-client-ui-${name}/lib/client.js`)),
  ));
  return {
    name: 'dsh-client-source-maps',
    apply: 'serve',
    enforce: 'pre',
    async load(id) {
      if (!clients.has(id) || existsSync(id + '.map')) return;
      const code = await readFile(id, 'utf8');
      return code.replace(/^[ \t]*\/\/# sourceMappingURL=client\.js\.map[ \t]*(?:\r?\n)?$/m, '');
    },
  };
}

export default defineConfig(({ command }) => ({
  define: { PORTAL_DESKTOP_HOME_DEV: JSON.stringify(useDevHome(command === 'serve')) },
  plugins: [react(), dshClientSourceMaps(), viteLicenses('RENDERER-LICENSES.txt')],
  root: 'desktop/renderer', publicDir: '../generated', base: './',
  build: { outDir: path.resolve('.vite/renderer/main_window') },
}));
