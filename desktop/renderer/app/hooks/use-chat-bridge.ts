import { t } from '../../locales/app';
import { runGlobalShortcut } from '../services/global-shortcuts';
import { getShortcutBindings, subscribeShortcutBindings } from '../../shared/shortcuts';
import { useEffect, useLayoutEffect, useRef, type RefObject } from 'react';
import type { AppModel } from '../models/app';
import { validPlaceTarget } from '../../shared/lib/navigation';
import { isChatSceneActivityMap, isSceneSendMap } from '../../../shared/chat/activity';
import { dshRuntime } from '../../plugins/dsh/runtime';
import type { WorkTaskOverview } from '../../../shared/work/split';
import { sceneProgressReader } from '../../work/runtime/scene-progress';
import { canDelegateWorkChoice, type WorkGoal, type WorkItem } from '../../../shared/work/domain';
import { readBeingThemeProposal, activeDesktopTheme } from '../../../shared/theme';
import { chatConnectorAction, chatConnectorOperation } from '../../../shared/chat/connectors';
import {
  chatConnectorIcons,
  enableChatConnectorBatch,
  runChatConnectorAction,
} from '../../connectors/services/chat-connectors';

import { HOME_DEV } from '../../../shared/home/api';
import { ChatHost } from '../../shared/services/chat-host';

export function createChatHost(app: AppModel, source: string) {
  let pendingFeedback: { id: string; context: string | undefined } | undefined;
  const { openSkydive } = app.api;
  const scope = new URL(source).searchParams.get('delivery_scope');
  return new ChatHost(source, {
    hasChatSession: (sceneId) => app.chatSource === source && app.hasChatSession(sceneId),
    workChoiceSent: (id) => app.work.workChoiceSent(id),
    currentSession() {
      const scene = app.snapshot?.chatScene;
      if (app.chatSource !== source || !scene) return;
      return {
        id: scene.scene_id,
        label: scene.scene_meta.scene_label,
        scope: app.chatHistoryScope,
      };
    },
    ready() {
      if (app.chatSource === source) app.frameLoaded();
    },
    openSkydive:
      openSkydive && scope && app.snapshot?.skydiveAvailable
        ? async (sceneId) => {
            const current = () =>
              app.chatSource === source && app.snapshot?.chatScene?.scene_id === sceneId;
            if (!current()) return null;
            const text = await openSkydive(scope).catch((error) => {
              app.toast(error);
              return null;
            });
            if (text && !current()) {
              app.toast(t('skydiveChatChanged'));
              return null;
            }
            return text;
          }
        : undefined,
    openExamples(fromFloatingComposer) {
      if (app.chatSource !== source) return;
      app.openUIExamples();
      if (fromFloatingComposer && app.floatingComposerOpen)
        void app.run(async () => app.api.showFloatingComposerChat?.());
    },
    feedback: HOME_DEV
      ? (text) => {
          if (app.chatSource === source) app.openFeedback({ kind: 'message', text });
        }
      : undefined,
    requestFeedbackDraft: HOME_DEV
      ? (fromFloatingComposer) => {
          if (app.chatSource !== source) return;
          if (!app.homeState?.authenticated) {
            void app.homeAction('login');
            return;
          }
          pendingFeedback = { id: crypto.randomUUID(), context: app.homeState.contextVersion };
          if (fromFloatingComposer && app.floatingComposerOpen)
            void app.run(async () => app.api.showFloatingComposerChat?.());
          return pendingFeedback.id;
        }
      : undefined,
    editFeedbackDraft: HOME_DEV
      ? (replyId, text, category, requestId) => {
          if (app.chatSource !== source || app.feedback) return;
          if (
            requestId &&
            (pendingFeedback?.id !== requestId ||
              !app.homeState?.authenticated ||
              pendingFeedback.context !== app.homeState.contextVersion)
          )
            return;
          pendingFeedback = undefined;
          app.openFeedback({ kind: 'draft', text, category, replyId });
        }
      : undefined,
    edit: app.api.editChat,
    copyText: app.api.copyText,
  });
}

export function useChatBridge(
  app: AppModel,
  frame: RefObject<HTMLDivElement | null>,
  host?: ChatHost,
) {
  const visibleTasks = useRef(new Map<string, WorkTaskOverview>());
  const refreshWorkProgress = useRef<() => void>(undefined);
  // Follow the model so disconnect/reload resets clear the pet's work status too.
  useEffect(() => {
    dshRuntime.updateActivity(app.chatSceneActivity);
  }, [app.chatSceneActivity]);
  useEffect(() => {
    dshRuntime.openSession = async (id) => {
      await app.changeChatSession('select', id);
      app.navigate('chat');
    };
    const stopNotice = app.api.dshPlugins?.onModelNotice?.((message) => app.toast(message));
    return () => {
      dshRuntime.openSession = undefined;
      stopNotice?.();
    };
  }, [app]);
  useLayoutEffect(() => {
    app.chatHost = host;
    return () => {
      app.chatHost = undefined;
    };
  }, [app, host]);
  useLayoutEffect(() => {
    const panel = frame.current;
    const header = document.querySelector<HTMLElement>('#chat-view > .topbar');
    if (!panel || !header) return;
    let pending = 0;
    const measure = () => {
      const chat = panel.getBoundingClientRect();
      if (!chat.height) return;
      const top = header.getBoundingClientRect();
      const inset = top.height ? Math.max(0, Math.min(128, Math.ceil(top.bottom - chat.top))) : 0;
      panel.style.setProperty('--chat-top-inset', inset + 'px');
      if (inset === app.chatTopInset) return;
      app.chatTopInset = inset;
      app.post({ type: 'beings:chat-top-inset', value: inset });
    };
    const schedule = () => {
      cancelAnimationFrame(pending);
      pending = requestAnimationFrame(measure);
    };
    const observer = new ResizeObserver(schedule);
    observer.observe(panel);
    observer.observe(header);
    // Let the drawer coordinator measure the destination before reading the
    // header. During a view switch both panes still occupy their old slots.
    schedule();
    window.addEventListener('resize', schedule);
    return () => {
      observer.disconnect();
      cancelAnimationFrame(pending);
      window.removeEventListener('resize', schedule);
    };
  }, [app, frame, app.startup, app.view, app.chatSource]);
  useEffect(() => {
    app.post({
      type: 'beings:permission-state',
      mode: app.permissionMode,
      open: app.permissionSettingsOpen,
      revision: host?.revision,
    });
  }, [app, host, app.chatLoading, app.permissionMode, app.permissionSettingsOpen, app.chatSource]);
  const sceneIds = app.snapshot?.chatSessions?.map((scene) => scene.scene_id).join('|');
  useEffect(() => {
    if (app.homeOnly) return;
    let disposed = false;
    const forward = (snapshot: import('../../../shared/subagent/tasks').SceneTaskSnapshot) => {
      if (!disposed && snapshot.endpoint === app.snapshot?.settings.endpoint)
        app.post({
          type: 'beings:scene-tasks',
          ...snapshot,
          revision: host?.revision,
        });
    };
    const refresh = () => {
      void app.api
        .sceneTasks?.()
        .then(forward)
        .catch(() => {});
    };
    const stop = app.api.onSceneTasks?.(forward);
    refresh();
    return () => {
      disposed = true;
      stop?.();
    };
  }, [
    app,
    host,
    app.chatLoading,
    app.snapshot?.settings.endpoint,
    app.snapshot?.settings.portalConfigPath,
    app.snapshot?.portal.phase,
    app.snapshot?.portal.pid,
    app.chatSource,
    sceneIds,
    app.homeOnly,
  ]);
  useEffect(() => {
    const sceneId = app.snapshot?.chatScene?.scene_id,
      endpoint = app.work.endpoint;
    if (!app.hasToken || !app.chatSource || app.chatLoading || !sceneId || !endpoint) return;
    const revision = new URL(app.chatSource).searchParams.get('revision');
    const { refresh, dispose } = sceneProgressReader(app.work, sceneId, (progress) => {
      visibleTasks.current = new Map(progress?.targets.map((task) => [task.id, task]));
      app.post({ type: 'beings:work-splits', revision, sceneId, progress });
    });
    refreshWorkProgress.current = refresh;
    void refresh();
    const stop = app.api.onWorkChanged?.((changedEndpoint) => {
      if (changedEndpoint === endpoint) void refresh();
    });
    window.addEventListener('focus', refresh);
    return () => {
      dispose();
      visibleTasks.current.clear();
      stop?.();
      refreshWorkProgress.current = undefined;
      window.removeEventListener('focus', refresh);
    };
  }, [
    app,
    host,
    app.chatSource,
    app.chatLoading,
    app.work.endpoint,
    app.snapshot?.chatScene?.scene_id,
  ]);
  useEffect(() => {
    const close = () => {
      app.floatingComposerOpen = false;
      app.post({ type: 'beings:floating-composer-close' });
      app.changed();
    };
    const stopClosed = app.api.onFloatingComposerClosed?.(close);
    const stopPlacement = app.api.onFloatingComposerPlacement?.((placement) => {
      if (!app.floatingComposerOpen || !app.chatSource) return;
      const revision = new URL(app.chatSource).searchParams.get('revision');
      app.post({ type: 'beings:floating-composer-placement', placement, revision });
    });
    return () => {
      stopClosed?.();
      stopPlacement?.();
    };
  }, [app]);
  useEffect(
    () => () => {
      if (app.floatingComposerOpen) void app.setFloatingComposer(false);
    },
    [app, app.chatSource],
  );
  useEffect(
    () =>
      subscribeShortcutBindings(() => {
        app.post({ type: 'beings:shortcut-bindings', bindings: getShortcutBindings() });
      }),
    [app],
  );
  const settingsVisible = app.clientSettingsOpen || !!app.settingsRoute;
  useEffect(() => {
    const refresh = () =>
      app.post({
        type: 'beings:chat-connector-refresh',
        revision: new URL(app.chatSource || 'https://invalid').searchParams.get('revision'),
      });
    let homeContext: string | undefined;
    const stop = app.api.home?.subscribe((state) => {
      if (!settingsVisible && homeContext !== state.contextVersion) refresh();
      homeContext = state.contextVersion;
    });
    if (!settingsVisible) {
      refresh();
      window.addEventListener('focus', refresh);
    }
    return () => {
      stop?.();
      window.removeEventListener('focus', refresh);
    };
  }, [app, settingsVisible, app.chatSource]);
  useEffect(() => {
    let enablingSubagent = false;
    let connectionNotice = '';
    const receive = (event: MessageEvent) => {
      if (!host || host.source !== app.chatSource) return;
      const message = event.data;
      if (!message || typeof message !== 'object') return;
      if (message.revision !== host.revision) return;
      if (message.type === 'beings:chat-refreshed') {
        const pending = app.chatRefresh;
        if (!pending || message.id !== pending.id || typeof message.ok !== 'boolean') return;
        app.chatRefresh = undefined;
        if (pending.sceneId !== app.snapshot?.chatScene?.scene_id) return;
        const failure = t('refreshChatFailed');
        if (!message.ok) app.toastError(failure);
        else if (app.toastMessage === failure) app.toast('');
        return;
      }
      if (message.type === 'beings:apply-theme-proposal') {
        const proposal = readBeingThemeProposal(message.proposal);
        if (!proposal) return;
        const { variant, surface, foreground, accent } = proposal;
        const current = activeDesktopTheme(app.themePreferences, variant);
        void app
          .changeDesktopTheme({
            variant,
            theme: { ...current, surface, foreground, ink: foreground, accent },
            activate: true,
          })
          .then((applied) => {
            if (applied) app.toast(t('themeApplied'));
          });
        return;
      }
      if (message.type === 'beings:chat-connector-icons') {
        const source = host.source;
        const session = app.homeState?.sessionVersion;
        const account = app.homeState?.accountId;
        void chatConnectorIcons(app)
          .catch(() => [])
          .then((icons) => {
            if (
              app.chatSource === source &&
              app.homeState?.sessionVersion === session &&
              app.homeState?.accountId === account
            ) {
              app.post({ type: 'beings:chat-connector-icons', revision: message.revision, icons });
            }
          });
        return;
      }
      if (
        message.type === 'beings:chat-connector' &&
        typeof message.id === 'string' &&
        message.id.length <= 64
      ) {
        const operation = message.operation;
        const source = host.source;
        const sceneId = app.snapshot?.chatScene?.scene_id ?? '';
        const homeSession = app.homeState?.sessionVersion;
        const current = () =>
          app.chatSource === source &&
          app.homeState?.sessionVersion === homeSession &&
          (app.snapshot?.chatScene?.scene_id ?? '') === sceneId &&
          sceneId === message.sceneId;
        if (!current()) return;
        if (operation === 'enable-batch') {
          if (!Array.isArray(message.items) || !message.items.length || message.items.length > 500)
            return;
          const items = (message.items as { action?: unknown; binding?: unknown }[]).flatMap(
            (item) => {
              const action = chatConnectorAction(item?.action);
              const binding = chatConnectorAction(item?.binding);
              if (
                !action ||
                chatConnectorOperation(action) !== 'enable' ||
                binding?.kind !== 'connector_tool_enablement'
              )
                return [];
              return [{ action, binding }];
            },
          );
          if (items.length !== message.items.length) return;
          void enableChatConnectorBatch(app, items, current).then(
            (batch) => {
              if (current())
                app.post({
                  type: 'beings:chat-connector-result',
                  id: message.id,
                  revision: message.revision,
                  batch,
                });
            },
            () => {
              if (current())
                app.post({
                  type: 'beings:chat-connector-result',
                  id: message.id,
                  revision: message.revision,
                  failed: true,
                });
            },
          );
          return;
        }
        const action = chatConnectorAction(message.action);
        if (
          !action ||
          operation === 'enable' ||
          (operation !== 'read' && operation !== chatConnectorOperation(action))
        )
          return;
        void runChatConnectorAction(app, action, operation, current).then(
          (card) => {
            if (current())
              app.post({
                type: 'beings:chat-connector-result',
                id: message.id,
                revision: message.revision,
                card,
              });
          },
          () => {
            if (current())
              app.post({
                type: 'beings:chat-connector-result',
                id: message.id,
                revision: message.revision,
                failed: true,
              });
          },
        );
        return;
      }
      if (message.type === 'beings:floating-composer-failed' && app.floatingComposerOpen) {
        void app.setFloatingComposer(false);
        app.toast(t('couldntOpenFloatingInput'));
        return;
      }
      if (message.type === 'beings:floating-composer-focus' && app.floatingComposerOpen) {
        void app.run(async () => {
          await app.api.floatingComposer?.(true);
        });
        return;
      }
      if (message.type === 'beings:floating-composer-move' && app.floatingComposerOpen) {
        void app.api.moveFloatingComposer?.(message.dx, message.dy).catch(() => {});
        return;
      }
      if (
        message.type === 'beings:floating-composer-layout' &&
        app.floatingComposerOpen &&
        typeof message.expanded === 'boolean' &&
        Number.isSafeInteger(message.height)
      ) {
        const source = host.source;
        void app.api
          .layoutFloatingComposer?.(message.expanded, message.height)
          .then((placement) => {
            if (placement && app.floatingComposerOpen && app.chatSource === source) {
              app.post({
                type: 'beings:floating-composer-placement',
                placement,
                revision: message.revision,
              });
            }
          })
          .catch(() => {});
        return;
      }
      if (message.type === 'beings:chat-autofocus-request') {
        // On reload, the native request can exist before React restores its modal.
        void Promise.resolve(app.api.toolApprovalPending?.()).then(
          (pending) => {
            if (
              !pending &&
              app.view === 'chat' &&
              !document.querySelector('dialog:modal') &&
              (document.activeElement === document.body || document.activeElement === frame.current)
            ) {
              app.post({ type: 'beings:focus-chat-composer', revision: message.revision });
            }
          },
          () => {},
        );
        return;
      }
      if (
        message.type === 'beings:work-progress-refresh' &&
        message.sceneId === app.snapshot?.chatScene?.scene_id
      ) {
        refreshWorkProgress.current?.();
        return;
      }
      if (
        message.type === 'beings:work-source' &&
        typeof message.itemId === 'string' &&
        typeof message.sceneId === 'string' &&
        message.sceneId === app.snapshot?.chatScene?.scene_id
      ) {
        const source = visibleTasks.current.get(message.itemId)?.chatSource;
        if (source && app.hasChatSession(source.sceneId))
          void app.run(() => app.changeChatSession('select', source.sceneId, source.seq));
        return;
      }
      if (
        message.type === 'beings:work-decision' &&
        typeof message.id === 'string' &&
        typeof message.itemId === 'string' &&
        typeof message.sceneId === 'string' &&
        message.sceneId === app.snapshot?.chatScene?.scene_id
      ) {
        const task = visibleTasks.current.get(message.itemId);
        const finish = (error?: string) => {
          if (
            host.source !== app.chatSource ||
            (message.kind !== 'delegate' && message.sceneId !== app.snapshot?.chatScene?.scene_id)
          )
            return;
          app.post({
            type: 'beings:work-decision-result',
            id: message.id,
            revision: message.revision,
            error,
          });
        };
        const fail = (failure: Error) => {
          refreshWorkProgress.current?.();
          finish(failure.message);
        };
        if (message.kind === 'delegate') {
          const id = message.requestId;
          const question =
            task?.stage === 'blocked' && task.inputRequest?.id === id
              ? task.inputRequest
              : task?.questions?.find((row) => row.id === id);
          if (!task || typeof id !== 'string' || !question || !canDelegateWorkChoice(question)) {
            finish(t('theQuestionChangedReviewItAgain'));
            return;
          }
          void app.work.delegateChoice(task.id, id).then(() => finish(), fail);
        } else if (message.kind === 'input') {
          const request = task?.inputRequest;
          if (
            !request ||
            task?.stage !== 'blocked' ||
            request.id !== message.requestId ||
            request.planVersion !== message.planVersion ||
            !Array.isArray(message.answers) ||
            message.answers.length !== request.questions.length ||
            !request.questions.every((_, index) => {
              const answer = message.answers[index];
              return typeof answer === 'string' && answer.trim() && answer.length <= 2000;
            })
          ) {
            finish(t('theQuestionChangedReviewItAgain'));
            return;
          }
          void app.work.answerInput(request, message.answers).then(() => finish(), fail);
        } else if (message.kind === 'accept') {
          if (!task?.result || task.result.id !== message.resultId || task.upstreamChanged) {
            finish(t('theDeliveryChangedCheckTheLatest'));
            return;
          }
          void app.work
            .acceptDelivery(task.id, task.result.id, message.expectedVersion)
            .then(() => finish(), fail);
        } else if (message.kind === 'answer') {
          if (
            !['answer', 'defer', 'reopen'].includes(message.action) ||
            !task?.questions?.some((question) => question.id === message.questionId)
          ) {
            finish(t('theQuestionChangedReviewItAgain'));
            return;
          }
          void app.work
            .answerQuestion(task.id, message.questionId, message.action, message.answer)
            .then(() => finish(), fail);
        }
        return;
      }
      if (message.type === 'beings:work-titles-request' && app.work.endpoint) {
        const source = host.source;
        void Promise.all([
          app.work.workRequest<WorkItem[]>('items'),
          app.work.workRequest<WorkGoal[]>('goals'),
        ])
          .then(([items, goals]) => {
            if (app.chatSource === source)
              app.post({
                type: 'beings:work-titles-result',
                revision: message.revision,
                titles: Object.fromEntries(
                  [...items, ...goals].map(({ id, title }) => [id, title]),
                ),
              });
          })
          .catch(() => {});
        return;
      }
      if (message.type === 'beings:home-chat-conflict') {
        app.refreshHome();
        return;
      }
      if (
        message.type === 'beings:connection' &&
        ['online', 'connecting', 'reconnecting', 'degraded', 'offline'].includes(message.state)
      ) {
        app.connection = message.state;
        app.workspace.connection(message.state === 'online');
        if (typeof message.notice === 'string' && message.notice.length <= 2000) {
          if (message.notice) {
            if (!connectionNotice || !app.toastMessage || app.toastMessage === connectionNotice)
              app.toast(message.notice);
          } else if (connectionNotice && app.toastMessage === connectionNotice) app.toast('');
          connectionNotice = message.notice;
        }
        app.changed();
        return;
      }
      if (message.type === 'beings:appearance-request') {
        app.postAppearance();
        app.post({ type: 'beings:shortcut-bindings', bindings: getShortcutBindings() });
        return;
      }
      if (app.localHistory.receive(message)) return;
      if (
        message.type === 'beings:history-target-result' &&
        typeof message.sceneId === 'string' &&
        Number.isSafeInteger(message.seq)
      ) {
        app.finishHistoryTarget(message.sceneId, message.seq, message.ok === true);
        return;
      }
      if (
        message.type === 'beings:attachment-source' &&
        message.file instanceof File &&
        typeof message.id === 'string'
      ) {
        void app.api
          .registerAttachmentSource?.(message.file)
          .then((token) =>
            app.post({
              type: 'beings:attachment-source-result',
              id: message.id,
              token,
              folder: app.api.attachmentFolderName?.(message.file),
              revision: message.revision,
            }),
          )
          .catch(() =>
            app.post({
              type: 'beings:attachment-source-result',
              id: message.id,
              token: null,
              revision: message.revision,
            }),
          );
        return;
      }
      if (app.town?.receiveContactDraft(message)) return;
      if (app.plugins.receiveDraft(message)) return;
      if (message.type === 'beings:scene-tasks-request') {
        const sceneIds = app.chatSceneStatuses.unobservedSceneIds(app.snapshot?.chatSessions ?? []);
        if (sceneIds.length)
          app.post({
            type: 'beings:scene-history-status-request',
            sceneIds,
            revision: message.revision,
          });
        void app.api
          .sceneTasks?.()
          .then((snapshot) => {
            if (
              snapshot.endpoint === app.snapshot?.settings.endpoint &&
              app.chatSource === host.source &&
              host.revision === message.revision
            )
              app.post({ type: 'beings:scene-tasks', ...snapshot, revision: message.revision });
          })
          .catch(() => {});
        return;
      }
      if (message.type === 'beings:subagent-tasks-open') {
        if (
          Array.isArray(message.taskIds) &&
          message.taskIds.length > 0 &&
          message.taskIds.length <= 200 &&
          message.taskIds.every((id: unknown) => typeof id === 'string' && id.length <= 256)
        ) {
          if (
            typeof message.selectedId === 'string' &&
            message.taskIds.includes(message.selectedId)
          )
            app.openWork(message.selectedId, true);
          else app.openSubagentTasks(message.taskIds);
        }
        return;
      }
      if (
        message.type === 'beings:subagent-enable' &&
        typeof message.id === 'string' &&
        message.id.length <= 64
      ) {
        const reply = (ok: boolean) => {
          if (app.chatSource === host.source && host.revision === message.revision)
            app.post({
              type: 'beings:subagent-enable-result',
              id: message.id,
              revision: message.revision,
              ok,
            });
        };
        const settings = app.snapshot?.settings;
        if (enablingSubagent || !settings) {
          reply(false);
          return;
        }
        enablingSubagent = true;
        void (async () => {
          await app.enableSubagent();
          reply(true);
        })()
          .catch(() => reply(false))
          .finally(() => {
            enablingSubagent = false;
          });
        return;
      }
      if (message.type === 'beings:scene-activity') {
        if (
          isChatSceneActivityMap(message.activity) &&
          (message.sends === undefined || isSceneSendMap(message.sends))
        )
          app.setChatSceneActivity(
            message.activity,
            message.outbox,
            message.failedTasks,
            message.sends,
          );
        return;
      }
      if (message.type === 'beings:scene-history-status') {
        if (isChatSceneActivityMap(message.activity))
          app.restoreChatSceneActivity(message.activity);
        return;
      }
      if (
        message.type === 'beings:image-copy' &&
        typeof message.id === 'string' &&
        message.id.length <= 64 &&
        typeof message.revision === 'string' &&
        message.revision.length <= 128 &&
        (message.data instanceof ArrayBuffer || ArrayBuffer.isView(message.data)) &&
        message.data.byteLength > 0 &&
        message.data.byteLength <= 128 * 1024 * 1024 &&
        typeof message.mime === 'string' &&
        /^image\/(png|jpeg|gif|webp)$/.test(message.mime)
      ) {
        const raw =
          message.data instanceof ArrayBuffer
            ? message.data
            : message.data.buffer.slice(
                message.data.byteOffset,
                message.data.byteOffset + message.data.byteLength,
              );
        const reply = (ok: boolean, error?: string) =>
          app.post({
            type: 'beings:image-copy-result',
            id: message.id,
            revision: message.revision,
            ok,
            ...(error ? { error } : {}),
          });
        void app.api.copyImage(raw, message.mime).then(
          () => reply(true),
          (error) => reply(false, error instanceof Error ? error.message : t('couldntCopyImage')),
        );
        return;
      }
      if (message.type === 'beings:history-scope-state') {
        if (message.sceneId !== undefined && message.sceneId !== app.snapshot?.chatScene?.scene_id)
          return;
        if (message.scope === 'current' || message.scope === 'all')
          app.setChatHistoryScope(message.scope);
        return;
      }
      if (message.type === 'beings:scene-sbs-state') {
        if (
          typeof message.show !== 'boolean' ||
          message.sceneId !== app.snapshot?.chatScene?.scene_id
        )
          return;
        app.chatShowSbsMessages = message.show;
        app.chatSbsSceneId = message.sceneId;
        app.changed();
        return;
      }
      if (message.type === 'beings:sbs-state') {
        if (typeof message.enabled === 'boolean') app.setSbsEnabled(message.enabled);
        else if (message.known === false) app.setSbsEnabled();
        return;
      }
      if (
        message.type === 'beings:being-name' &&
        typeof message.name === 'string' &&
        message.name.length <= 128
      ) {
        app.setHeartName(message.name.trim());
        return;
      }
      if (message.type === 'beings:sbs-activity') {
        if (
          message.origin !== null &&
          (typeof message.origin !== 'string' || message.origin.length > 64)
        )
          return;
        app.chatSbsOrigin = message.origin || undefined;
        app.chatSbsPhase =
          app.chatSbsOrigin && ['thinking', 'working', 'replying'].includes(message.phase)
            ? message.phase
            : undefined;
        app.changed();
        return;
      }
      if (message.type === 'beings:open-settings') {
        runGlobalShortcut(app, 'settings');
        return;
      }
      if (message.type === 'beings:model-settings') {
        app.openModelSettings();
        return;
      }
      if (message.type === 'beings:subagent-settings') {
        app.openSubagentSettings();
        return;
      }
      if (message.type === 'beings:permission-state-request') {
        app.post({
          type: 'beings:permission-state',
          mode: app.permissionMode,
          open: app.permissionSettingsOpen,
          revision: message.revision,
        });
        return;
      }
      if (message.type === 'beings:permission-dismiss') {
        app.closePermissionSettings();
        return;
      }
      if (message.type === 'beings:permission-settings') {
        if (document.querySelector('dialog[open]')) return;
        if (app.permissionSettingsOpen) {
          app.closePermissionSettings();
          return;
        }
        const rect = message.anchor;
        if (!rect || ![rect.left, rect.top, rect.bottom].every(Number.isFinite)) return;
        app.openPermissionSettings({ left: rect.left, top: rect.top, bottom: rect.bottom });
        return;
      }
      if (message.type === 'beings:home-chat') {
        runGlobalShortcut(app, 'chat');
        return;
      }
      if (message.type === 'beings:chat-search') {
        runGlobalShortcut(app, 'search');
        return;
      }
      if (message.type === 'beings:plugin-commands') {
        runGlobalShortcut(app, 'commands');
        return;
      }
      if (message.type === 'beings:return-settings' && app.settingsRoute === 'model') {
        app.returnToClientSettings();
        return;
      }
      if (message.type === 'beings:settings-route-dismissed' && app.settingsRoute === 'model') {
        app.dismissSettingsRoute();
        return;
      }
      if (message.type === 'beings:open-place' && validPlaceTarget(message)) {
        if (message.view === 'work') app.openWork(message.id, true, message.resultId);
        else app.navigate(message.view, message.id);
        return;
      }
      if (message.type === 'beings:search-index') {
        if (!app.searchOpen || message.query !== app.search) return;
        const entries = message.entries;
        if (
          !Array.isArray(entries) ||
          entries.length > 2000 ||
          !entries.every(
            (entry) =>
              entry &&
              typeof entry.id === 'string' &&
              /^history-\d+$/.test(entry.id) &&
              typeof entry.text === 'string' &&
              entry.text.length <= 1100 &&
              ['sceneId', 'sceneLabel', 'role', 'at'].every(
                (key) => typeof entry[key] === 'string' && entry[key].length <= 512,
              ),
          )
        )
          return;
        app.searchLoading = message.loading === true;
        app.searchError = typeof message.error === 'string' ? message.error.slice(0, 200) : '';
        app.searchEntries = entries;
        app.changed();
        return;
      }
      app.workspace.receive(message);
    };
    return host?.subscribe(receive);
  }, [app, frame, host]);
}
