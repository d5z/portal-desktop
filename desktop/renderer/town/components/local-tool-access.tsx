import { useEffect, useState } from 'react';
import type { LocalKit, LocalToolKind, LocalToolPermission } from '../../../shared/host/tools';
import { t } from '../../locales/town';
import { t as commonText } from '../../shared/locales/common';
import { AppPermissionHeader, AppPermissionSwitch } from '../../shared/components/app-permission';
import { AppTools, AppToolRow } from '../../shared/components/app-tools';
import { useConfirmation } from '../../shared/components/confirmation-dialog';
import { useModel } from '../../shared/hooks/use-model';
import type { TownModel } from '../models/town';
import styles from './local-tool-access.module.scss';

function ToolSwitch({
  town,
  item,
  being,
}: {
  town: TownModel;
  item: LocalToolPermission;
  being: string;
}) {
  const { loading, saving } = town.tools.access[item.kind];
  const status = !item.choice.enabled
    ? t('toolPaused')
    : item.available
      ? t('toolReady')
      : item.kind === 'custom'
        ? t('toolNotLoaded')
        : t('toolNeedsSetup');
  return (
    <AppPermissionSwitch
      being={town.localBeingName(being)}
      description={item.kind === 'kit' ? status + ' ' + t('localToolScope') : status}
      checked={item.choice.enabled}
      disabled={loading || !!saving}
      onChange={() => void town.tools.toggleTool(item)}
    />
  );
}

function KitTools({ town, item }: { town: TownModel; item: LocalToolPermission }) {
  const { loading, saving } = town.tools.access.kit;
  const { confirm, dialog } = useConfirmation({ modal: false });
  const [expanded, setExpanded] = useState(false);
  const [enablingAll, setEnablingAll] = useState(false);
  const disabled = item.tools.filter((tool) => tool.enabled === false);
  const editable = item.choice.enabled && !saving && !loading;
  const change = async (names: string[], enabled: boolean, batch = false) => {
    if (!editable) return;
    // Local manifests do not declare a reliable read-only capability.
    if (
      enabled &&
      !(await confirm({
        title: t('enableKitTools'),
        message: batch
          ? t('enableKitBatch', { app: item.name, count: names.length })
          : t('enableKitTool', { app: item.name, name: names[0] }),
        detail: t('kitToolImpact'),
        buttons: [commonText('cancel'), commonText('confirmEnableTools')],
      }))
    )
      return;
    if (batch) setEnablingAll(true);
    try {
      await town.tools.toggleTool(item, { names, enabled });
    } finally {
      if (batch) setEnablingAll(false);
    }
  };
  const managed = item.tools.every((tool) => typeof tool.enabled === 'boolean');
  return (
    <>
      <AppTools
        expanded={expanded}
        onToggle={() => setExpanded((value) => !value)}
        listId={item.choice.id}
        tools={item.tools}
        busy={!editable}
        enablingAll={enablingAll}
        enabledCount={managed ? item.tools.length - disabled.length : undefined}
        onEnableAll={
          managed && item.choice.enabled && disabled.length
            ? () =>
                void change(
                  disabled.map((tool) => tool.name),
                  true,
                  true,
                )
            : undefined
        }
        empty={<p className="field-help">{commonText('noTools')}</p>}
        searchText={(tool) => tool.name + ' ' + tool.description}
        renderTool={(tool) => (
          <AppToolRow
            key={tool.name}
            name={tool.name}
            title={tool.name}
            checked={tool.enabled === true}
            disabled={!editable || !managed}
            onChange={(enabled) => void change([tool.name], enabled)}
          >
            {tool.description && <small>{tool.description}</small>}
          </AppToolRow>
        )}
      />
      {dialog}
    </>
  );
}

export function LocalToolAccess({
  town,
  kind = 'kit',
  kit,
  query = '',
  showTools = false,
}: {
  town: TownModel;
  kind?: LocalToolKind;
  kit?: LocalKit;
  query?: string;
  showTools?: boolean;
}) {
  useModel(town);
  const tools = town.tools;
  const { inventory, error, saving, loading } = tools.access[kind];
  const supported = !!town.api.localToolPermissions && !!town.api.setLocalToolEnabled;
  useEffect(() => {
    if (supported) void tools.loadAccess(kind);
  }, [tools, kind, supported, tools.accessRevision, tools.revision, kit?.directory, kit?.version]);
  if (!supported) return null;
  const installed =
    kit &&
    inventory?.items.find(
      (item) =>
        item.directory === kit.directory && item.name === kit.name && item.version === kit.version,
    );
  const filter = query.trim().toLocaleLowerCase();
  const visible = inventory?.items.filter(
    (item) =>
      item.name.toLocaleLowerCase().includes(filter) ||
      item.tools.some((tool) => tool.name.toLocaleLowerCase().includes(filter)),
  );
  if (kind === 'custom' && !error && !visible?.length) return null;
  return (
    <section className={styles.access} aria-busy={!!saving || loading}>
      <AppPermissionHeader
        title={
          kit
            ? undefined
            : kind === 'kit'
              ? t('installedToolsHeading')
              : t('configuredToolsHeading')
        }
        disabled={!!saving || !!loading}
        onRefresh={() => void tools.loadAccess(kind)}
      />
      {error && <p role="alert">{t(error === 'load' ? 'toolInventoryError' : 'toolSaveError')}</p>}
      {loading && !inventory && <p role="status">{commonText('loading')}</p>}
      {inventory &&
        (kit ? (
          installed ? (
            <>
              <ToolSwitch town={town} item={installed} being={inventory.being} />
              {showTools && <KitTools key={installed.choice.id} town={town} item={installed} />}
            </>
          ) : (
            <p>{t('kitUnavailable')}</p>
          )
        ) : visible?.length ? (
          visible.map((item) => (
            <details key={item.choice.id} className={styles.item}>
              <summary>
                <bdi>{item.name}</bdi>
                {item.version && <small>{item.version}</small>}
              </summary>
              {item.directory && (
                <p>
                  <bdi>{item.directory}</bdi>
                </p>
              )}
              <ToolSwitch town={town} item={item} being={inventory.being} />
              {item.kind === 'kit' ? (
                <KitTools town={town} item={item} />
              ) : (
                !!item.tools.length && (
                  <details className={styles.list}>
                    <summary>{t('toolOperations', { count: item.tools.length })}</summary>
                    {item.tools.map((tool) => (
                      <div key={tool.name}>
                        <strong>
                          <bdi>{tool.name}</bdi>
                        </strong>
                        <p>{tool.description}</p>
                      </div>
                    ))}
                  </details>
                )
              )}
            </details>
          ))
        ) : (
          <p>{filter ? t('noMatchingTools') : t('noInstalledTools')}</p>
        ))}
    </section>
  );
}
export function LocalToolGroups({ town }: { town: TownModel }) {
  return (
    <>
      <LocalToolAccess town={town} />
      <LocalToolAccess town={town} kind="custom" />
    </>
  );
}
