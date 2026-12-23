import { enablePortalMode } from './connection';
import { PortalEntry } from './portal-entry';
import { loadDeployment } from './deployment';
import './language';
import { t as appText } from '../desktop/renderer/locales/app';
import { createRoot } from 'react-dom/client';
import { WebApp } from './page';
import './styles.scss';
import { InstallController } from './install';
import { applyInitialWebTheme } from './appearance';

applyInitialWebTheme();
const installation = new InstallController(window);
installation.start();
const root = createRoot(document.getElementById('root')!);
try {
  const { portal } = await loadDeployment();
  if (portal) enablePortalMode();
  root.render(
    portal ? (
      <PortalEntry portal={portal} installation={installation} />
    ) : (
      <WebApp installation={installation} />
    ),
  );
} catch {
  root.render(<button onClick={() => location.reload()}>{appText('reload')}</button>);
}
