import { cp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { prepareFilePreviews } from './scripts/prepare-file-previews.mjs';
import { writeThirdPartyLicenses } from './scripts/third-party-licenses.mjs';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import path from 'node:path';
import { useDevHome } from './scripts/home-environment.mjs';
import { attachmentAPI, siteMiddleware, webSettings } from './web/site-server.ts';
import { createProxy } from './web/proxy.mjs';
import { defaultThemes, dialoguePresets } from './desktop/shared/theme.ts';

export default defineConfig(async ({ command }) => {
  const deployment = process.env.WEB_DEPLOY_ENV;
  const dev = deployment
    ? deployment === 'dev'
    : command === 'serve'
      ? useDevHome(true)
      : process.env.BEING_HOME_BASE_URL === 'https://dev.beings.town/being-home/';
  const settings = command === 'serve' ? webSettings(dev, process.env, true) : undefined;
  const publicDir = path.resolve('node_modules/.cache/portal-web', command);
  await mkdir(publicDir, { recursive: true });
  await cp('web/public', publicDir, { recursive: true });
  // Keep the manifest, icons, scope and start URL relative to the same deployment path.
  const manifest = JSON.parse(await readFile('web/public/manifest.webmanifest', 'utf8'));
  const palettes = { ...defaultThemes };
  for (const [key, preset] of Object.entries(dialoguePresets)) palettes[key] = preset.palette;
  for (const [key, { surface }] of Object.entries(palettes)) {
    await writeFile(
      path.join(publicDir, `manifest.${key}.webmanifest`),
      JSON.stringify({ ...manifest, theme_color: surface, background_color: surface }),
    );
  }
  const slides = await prepareFilePreviews(publicDir);
  if (command === 'build') {
    await writeThirdPartyLicenses(path.join(publicDir, 'preview-licenses.txt'), [
      ...Object.keys(slides.metafile.inputs),
      'node_modules/exceljs/dist/exceljs.min.js',
    ]);
  }
  return {
    define: {
      PORTAL_WEB_ENVIRONMENT: JSON.stringify(deployment === 'cn' ? 'cn' : dev ? 'dev' : 'pre'),
    },
    publicDir,
    root: 'web',
    base: './',
    plugins: [
      react(),
      {
        name: 'town-web-api',
        configureServer(server) {
          const portal = siteMiddleware(settings);
          if (portal) server.middlewares.use(portal);
          server.middlewares.use(createProxy({ attachmentAPI }));
        },
      },
    ],
    server: settings && { host: settings.host, port: settings.port, strictPort: true },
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
