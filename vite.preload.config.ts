import { defineConfig } from 'vite';
import { desktopDefines } from './scripts/home-environment.mjs';
import { viteLicenses } from './scripts/third-party-licenses.mjs';
export default defineConfig(({ command }) => ({
  plugins: [viteLicenses('PRELOAD-LICENSES.txt')],
  define: desktopDefines(command === 'serve'),
  build: { rollupOptions: { external: ['electron'] } },
}));
