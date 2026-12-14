import { t } from '../locales/common';
import { useContext, useEffect, useState } from 'react';
import { connectorContextChanged, type ConnectorImport } from '../../../shared/home/connectors';
import { connectorWorkspaceImports } from '../services/connector-workspace-store';
import { ConnectorResourceAction, ConnectorWorkspaceFile } from './connector-workspace-file';

/** Resume interrupted saves inside the existing workspace, including after app restart. */
export function ConnectorWorkspaceImports() {
  const resources = useContext(ConnectorResourceAction);
  const [items, setItems] = useState<ConnectorImport[]>([]);
  useEffect(() => {
    let revision = 0;
    const refresh = async () => {
      const request = ++revision;
      const context = await resources?.context().catch(() => undefined);
      if (request === revision)
        setItems(
          context?.account && context.endpoint
            ? connectorWorkspaceImports(context).filter(
                (item) => !['ready', 'deleted'].includes(item.state),
              )
            : [],
        );
    };
    const changed = () => {
      void refresh();
    };
    const invalidate = () => {
      setItems([]);
      changed();
    };
    changed();
    window.addEventListener('focus', changed);
    window.addEventListener('beings:connector-imports-updated', changed);
    window.addEventListener(connectorContextChanged, invalidate);
    return () => {
      revision++;
      window.removeEventListener('focus', changed);
      window.removeEventListener('beings:connector-imports-updated', changed);
      window.removeEventListener(connectorContextChanged, invalidate);
    };
  }, [resources]);
  if (!items.length) return null;
  return (
    <section aria-label={t('pendingWorkspaceSaves')}>
      <h4>{t('fileSaveTasks')}</h4>
      {items.map((item) => (
        <ConnectorWorkspaceFile key={item.import_id} initial={item} />
      ))}
    </section>
  );
}
