import { useDevHome } from './home-environment.mjs';
import { startWeb } from '../out/web/server.mjs';

startWeb(useDevHome(true));
