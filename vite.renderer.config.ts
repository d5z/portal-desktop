import { defineConfig, normalizePath, type Plugin } from 'vite';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import react from '@vitejs/plugin-react';
import { desktopDefines } from './scripts/home-environment.mjs';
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
      // Vite versions served dependency URLs. Leave asset imports such as ?url to Vite.
      const file = id.replace(/\?v=[\da-f]+$/, '');
      if (!clients.has(file) || existsSync(file + '.map')) return;
      const code = await readFile(file, 'utf8');
      return code.replace(/^[ \t]*\/\/# sourceMappingURL=client\.js\.map[ \t]*(?:\r?\n)?$/m, '');
    },
  };
}

export default defineConfig(({ command }) => ({
  define: desktopDefines(command === 'serve'),
  plugins: [react(), dshClientSourceMaps(), viteLicenses('RENDERER-LICENSES.txt')],
  root: 'desktop/renderer', publicDir: '../generated', base: './',
  // Preparing another launch recreates these embedded pages, not the shell entry.
  server: { watch: { ignored: ['**/desktop/generated/**/*.html'] } },
  build: { outDir: path.resolve('.vite/renderer/main_window') },
}));
