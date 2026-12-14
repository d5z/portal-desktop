import { defineConfig } from 'vite';
import { useDevHome } from './scripts/home-environment.mjs';
import { viteLicenses } from './scripts/third-party-licenses.mjs';
export default defineConfig(({ command }) => ({
  plugins: [viteLicenses('PRELOAD-LICENSES.txt')],
  define: {
    PORTAL_DESKTOP_HOME_DEV: JSON.stringify(useDevHome(command === 'serve')),
  },
  build: { rollupOptions: { external: ['electron'] } },
}));
