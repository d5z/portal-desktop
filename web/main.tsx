import { enablePortalMode } from './connection';
import { PortalEntry, PortalStartup } from './portal-entry';
import { loadDeployment } from './deployment';
import './language';
import { t as appText } from '../desktop/renderer/locales/app';
import { createRoot } from 'react-dom/client';
import { t } from './locales';
import './styles.scss';
import { InstallController } from './install';
import { applyInitialWebTheme } from './appearance';

applyInitialWebTheme();
const installation = new InstallController(window);
installation.start();
const root = createRoot(document.getElementById('root')!);
root.render(<PortalStartup />);
const deployment = await loadDeployment().catch(() => null);
if (deployment?.portal) {
  enablePortalMode();
  root.render(
    <PortalEntry
      portal={deployment.portal}
      townOrigin={deployment.townOrigin}
      installation={installation}
    />,
  );
} else {
  root.render(
    <main className="web-login web-config-error">
      <p role="alert">{t(deployment ? 'missingHomeConfig' : 'deploymentLoadFailed')}</p>
      <button className="primary" onClick={() => location.reload()}>
        {appText('reload')}
      </button>
    </main>,
  );
}
