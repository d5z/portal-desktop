import { attachmentAPI } from './web/attachment-api.ts';
import { cp, mkdir } from 'node:fs/promises';
import { prepareFilePreviews } from './scripts/prepare-file-previews.mjs';
import { writeThirdPartyLicenses } from './scripts/third-party-licenses.mjs';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import path from 'node:path';
import { useDevHome } from './scripts/home-environment.mjs';
import { createProxy } from './web/proxy.mjs';

export default defineConfig(async ({ command }) => {
  const publicDir = path.resolve('node_modules/.cache/portal-web', command);
  await mkdir(publicDir, { recursive: true });
  await cp('web/public', publicDir, { recursive: true });
  const slides = await prepareFilePreviews(publicDir);
  if (command === 'build') {
    await writeThirdPartyLicenses(path.join(publicDir, 'preview-licenses.txt'), [
      ...Object.keys(slides.metafile.inputs),
      'node_modules/exceljs/dist/exceljs.min.js',
    ]);
  }
  return {
    define: { PORTAL_DESKTOP_HOME_DEV: JSON.stringify(useDevHome(command === 'serve')) },
    publicDir,
    root: 'web',
    base: './',
    plugins: [
      react(),
      {
        name: 'town-web-api',
        configureServer(server) {
          server.middlewares.use(createProxy({ attachmentAPI }));
        },
      },
    ],
    server: { host: '127.0.0.1', port: 5174 },
    build: {
      target: 'es2022',
      outDir: path.resolve('out/web/public'),
      emptyOutDir: true,
      rollupOptions: {
        input: {
          index: path.resolve('web/index.html'),
          chat: path.resolve('web/conversation.html'),
        },
      },
    },
  };
});
