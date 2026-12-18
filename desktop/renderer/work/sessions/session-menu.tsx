import { t } from '../../locales/work';
import type { AppModel } from '../../app/models/app';
import { beingTaskActions, workSessionStages } from '../../../shared/work/view';
import type { WorkMenuAction, useWorkActions } from '../components/actions';
import { WorkIconButton } from '../components/controls';
import type { WorkView } from '../hooks/use-work-view';

export function SessionMenu({
  app,
  view,
  workActions,
  refreshSession,
}: {
  app: AppModel;
  view: WorkView;
  workActions: ReturnType<typeof useWorkActions>;
  refreshSession?: () => void;
}) {
  const work = app.work;
  const { selected, selectedItem, conversationItem, latest, title } = view;
  if (!selected || work.importing) return null;
  const nativeSession =
    selected.tasks.find((task) => task.id === work.selectedId) ?? selected.tasks[0];
  const props = workActions.menuProps(t('currentSessionActions'), title, () => {
    const actions: WorkMenuAction[] = [];
    if (refreshSession)
      actions.push({
        label: t('refreshSessionStatus'),
        icon: 'refresh',
        run: () => {
          if (!work.refreshingSession) refreshSession();
        },
      });
    if (nativeSession?.nativeOpen && nativeSession.nativeOpen.target !== 'work')
      actions.push({
        label: nativeSession.nativeOpen.label,
        icon: nativeSession.nativeOpen.target ? 'conversation' : 'open',
        run: () => void app.run(() => work.openNativeSession(nativeSession.id)),
      });
    if (!conversationItem) actions.push(...workActions.trackAction(selected.id));
    if (!selectedItem && conversationItem) {
      actions.push({
        label: t('openParentTask'),
        icon: 'open',
        run: () => work.select(conversationItem.id),
      });
      actions.push({
        label:
          conversationItem.stage === 'blocked'
            ? beingTaskActions().blocked.label
            : t('discussWithBeing'),
        icon: 'conversation',
        run: () => void app.run(() => workActions.discussItem(conversationItem)),
      });
    } else if (!selectedItem && latest)
      actions.push({
        label:
          workSessionStages[latest.status] === 'blocked'
            ? beingTaskActions().blocked.label
            : t('reviewWithBeing'),
        icon: 'conversation',
        run: () => void app.run(() => workActions.discussSession(title, latest)),
      });
    if (work.snapshot?.importedTaskIds?.includes(selected.id))
      actions.push({
        label: t('removeImportedSession'),
        icon: 'delete',
        danger: true,
        run: () => workActions.confirmDelete('importedTask', selected.id, title),
      });
    return actions;
  });
  return (
    <WorkIconButton
      icon="more"
      compact
      label={t('currentSessionActions')}
      {...props}
      onClick={props.onContextMenu}
    />
  );
}
