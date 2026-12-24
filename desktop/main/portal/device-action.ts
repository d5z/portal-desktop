import {
  desktopActions,
  type AppScope,
  type SiteRule,
  type SystemApp,
  type NativeView,
  type DesktopProposal,
  systemApps,
  type DevicePermissions,
  type DraftContent,
  recordingTypes,
  type SystemFileSource,
} from '../../shared/devices';
import { appScope, NativeTask, type NativePlatform } from './native-task';
import type { ApprovalPrompt } from '../chat/tool-approval';
import { MAX_CLIENT_RESPONSE_LENGTH } from '../../shared/security';
import type { ClientCommandRequest } from '../../shared/capabilities/types';
import { t } from '../locales/portal';
import { t as chatText } from '../locales/chat';

interface DeviceActionOptions extends NativePlatform {
  appName: string;
  notifyDisabled?(scene: string, missing: unknown, kind: 'task', id: string): void;
  saveAppGrant(
    policy: DevicePermissions,
    submission: string,
    grant: AppScope & { rule: SiteRule },
    signal: AbortSignal,
  ): Promise<DevicePermissions>;
  permissions(signal: AbortSignal, task?: string): Promise<DevicePermissions>;
  submission(id: string, scene: string, manual: boolean, task: boolean): object | undefined;
  confirm(input: ApprovalPrompt): Promise<boolean>;
  draft(endpoint: string, scene: string, content: DraftContent, signal: AbortSignal): Promise<void>;
  pick(title: string, extensions: string[]): Promise<string | undefined>;
  systemCopy(
    id: string,
    capability: SystemFileSource,
    revision: number,
    path: string,
    signal: AbortSignal,
  ): Promise<Exclude<DraftContent, { text: string }>>;
}
export function deviceActions(options: DeviceActionOptions) {
  const skipped = new WeakMap<object, Set<string>>();
  const recordings = new WeakMap<object, Set<string>>();
  return async (request: ClientCommandRequest, signal: AbortSignal) => {
    const {
      id,
      summary,
      manual,
      task = false,
      tool,
      revision,
      extensions,
      disabledDevices,
      arguments: args,
    } = JSON.parse(request.args);
    const denied = () => new Error(t('deviceDenied'));
    // A task can have no callable device tools. This notification never enters
    // the consent or execution path and carries no task text.
    if (task === true && Array.isArray(disabledDevices)) {
      if (!request.sceneId || typeof id !== 'string' || !id) throw denied();
      const policy = await options.permissions(signal, id);
      if (!options.submission(id, request.sceneId, false, true)) throw denied();
      options.notifyDisabled?.(
        request.sceneId,
        disabledDevices.filter((cap) => !policy.enabled.includes(cap)),
        'task',
        id,
      );
      return 'notified';
    }
    const confirmSource = manual !== false;
    if (
      typeof id !== 'string' ||
      !id ||
      typeof task !== 'boolean' ||
      !request.sceneId ||
      typeof summary !== 'string' ||
      !summary.trim() ||
      !args ||
      typeof args !== 'object' ||
      Array.isArray(args)
    )
      throw denied();
    const scene = request.sceneId;
    const source = () => options.submission(id, scene, confirmSource, task);
    const permissions = () => options.permissions(signal, task ? id : undefined);
    let policy = await permissions();
    const submission = source();
    if (!submission) throw denied();
    let activeRevision = revision;
    const current = () => {
      signal.throwIfAborted();
      if (submission !== source() || activeRevision !== policy.revision) throw denied();
    };
    current();
    const recheck = async () => {
      current();
      const saved = await permissions();
      current();
      if (saved.scope !== policy.scope || saved.revision !== activeRevision) throw denied();
    };
    const insert = async (content: DraftContent) => {
      if (
        'text' in content &&
        (!content.text.trim() || content.text.length > MAX_CLIENT_RESPONSE_LENGTH)
      )
        throw new Error(t('draftUnavailable'));
      await recheck();
      await options.draft(request.endpoint, scene, content, signal);
      return activeRevision === revision ? 'draft' : 'draft-saved';
    };
    const systemTask = (view: NativeView, source?: SystemApp) => {
      const saved = policy.appGrants ?? [];
      const grants = source
        ? {
            saved,
            save: async (scope: AppScope, rule: SiteRule, taskSignal: AbortSignal) => {
              await recheck();
              if (scope.source !== source) throw denied();
              const next = await options.saveAppGrant(
                policy,
                id,
                { ...scope, rule },
                AbortSignal.any([signal, taskSignal]),
              );
              if (next.scope !== policy.scope || next.revision !== activeRevision + 1)
                throw denied();
              policy = next;
              activeRevision = next.revision;
            },
          }
        : undefined;
      const old =
        source &&
        saved.find(
          (entry) =>
            entry.key === appScope(source, view.action === 'systemCopy' ? 'copy' : 'picker').key,
        );
      return new NativeTask(
        grants ? { ...view, grants: true, being: policy.being, savedRule: old?.rule } : view,
        id,
        recheck,
        options,
        grants,
      );
    };
    const confirmTask = (native: NativeTask) =>
      options.confirm({
        title: confirmSource ? chatText('selectChatSource', { summary }) : t('deviceTitle'),
        message: summary,
        detail: '',
        signal,
        focusDialog: true,
        native,
      });
    if (
      tool === 'portal_desktop_action' &&
      typeof args.action === 'string' &&
      Object.hasOwn(desktopActions, args.action)
    ) {
      const count = Object.keys(args).length;
      if (args.action === 'clickEditor') {
        if (
          count !== 3 ||
          ![args.xPercent, args.yPercent].every((n) => Number.isInteger(n) && n >= 0 && n < 100)
        )
          throw denied();
      } else if (args.action === 'typeText') {
        if (
          count !== 2 ||
          typeof args.text !== 'string' ||
          !args.text.trim() ||
          args.text.length > MAX_CLIENT_RESPONSE_LENGTH ||
          /[\p{Cc}\p{Cs}\u2028-\u202e\u2066-\u2069]/u.test(args.text)
        )
          throw denied();
      } else if (count === 2 && (args.action === 'contactEmail' || args.action === 'pickPhoto')) {
        if (typeof args.permissionOnly !== 'boolean') throw denied();
      } else if (count !== 1) throw denied();
      const proposal: DesktopProposal = args;
      const capability = desktopActions[proposal.action];
      const adapter =
        capability === 'contacts'
          ? options.contactEmail
          : capability === 'photos'
            ? options.pickPhoto
            : capability === 'inputControl' || capability === 'screenCapture'
              ? options.windows
              : options[capability];
      if (!policy.enabled.includes(capability) || !adapter) throw denied();
      const declined = skipped.get(submission) ?? new Set<string>();
      if (declined.has(capability)) return 'skipped';
      declined.add(capability);
      skipped.set(submission, declined);
      const native = systemTask(
        { ...proposal, appName: options.appName },
        capability === 'screenCapture' || capability === 'inputControl' ? undefined : capability,
      );
      if (!native.view.permissionOnly && native.view.savedRule === 'deny') return 'skipped';
      const accepted = await confirmTask(native);
      if (!accepted || !native.outcome)
        return activeRevision === revision ? 'skipped' : 'skipped-saved';
      if (native.outcome !== 'unverified') declined.delete(capability);
      await recheck();
      if (native.outcome === 'configured')
        return activeRevision === revision ? 'configured' : 'configured-saved';
      return typeof native.outcome === 'string' ? native.outcome : insert(native.outcome);
    }
    if (
      tool === 'portal_record' &&
      (args.source === 'microphone' || args.source === 'camera') &&
      policy.enabled.includes(args.source) &&
      Object.keys(args).length === 1
    ) {
      const requested = recordings.get(submission) ?? new Set<string>();
      if (requested.has(args.source)) return 'skipped';
      requested.add(args.source);
      recordings.set(submission, requested);
      const media: NonNullable<ApprovalPrompt['media']> = {
        submission: id,
        view: { source: args.source, appName: options.appName },
        recheck,
        current,
      };
      const accepted = await options.confirm({
        title: confirmSource ? chatText('selectChatSource', { summary }) : t('deviceTitle'),
        message: summary,
        detail: '',
        signal,
        focusDialog: true,
        media,
      });
      if (!accepted || !media.bytes) return 'skipped';
      const { source } = media.view;
      return insert({
        name: source + '-' + Date.now() + '.webm',
        mime: recordingTypes[source],
        bytes: media.bytes,
      });
    }
    if (
      tool === 'portal_system_file' &&
      (systemApps.includes(args.source) || args.source === 'screenCapture') &&
      policy.enabled.includes(args.source) &&
      (Object.keys(args).length === 1 ||
        (Object.keys(args).length === 2 &&
          args.source !== 'screenCapture' &&
          typeof args.permissionOnly === 'boolean')) &&
      Array.isArray(extensions) &&
      extensions.length
    ) {
      const titles = {
        screenCapture: t('pickScreenshot'),
        calendar: t('pickCalendar'),
        contacts: t('pickContacts'),
        mail: t('pickMail'),
        reminders: t('pickReminders'),
        notes: t('pickNotes'),
        photos: t('pickPhotos'),
      };
      const source: SystemFileSource = args.source;
      const title = titles[source];
      const declined = skipped.get(submission) ?? new Set<string>();
      const operation = 'copy:' + source;
      if (source === 'screenCapture') {
        const accepted = await options.confirm({
          title: confirmSource ? chatText('selectChatSource', { summary }) : t('deviceTitle'),
          message: title,
          detail: t('deviceContext', { summary, detail: t('deviceFileHint') }),
          signal,
          focusDialog: true,
        });
        if (!accepted) throw denied();
        await recheck();
      } else {
        const only = args.permissionOnly === true;
        const native = systemTask(
          { action: 'systemCopy', source, appName: options.appName, permissionOnly: only },
          source,
        );
        if (declined.has(operation) || (!only && native.view.savedRule === 'deny'))
          return 'skipped';
        declined.add(operation);
        skipped.set(submission, declined);
        if (only || confirmSource || native.view.savedRule !== 'allow') {
          if (!(await confirmTask(native)) || !native.outcome) return 'skipped';
          await recheck();
          if (only) {
            declined.delete(operation);
            return activeRevision === revision ? 'configured' : 'configured-saved';
          }
        }
      }
      current();
      const path = await options.pick(title, extensions);
      if (!path) {
        if (source === 'screenCapture') throw denied();
        return activeRevision === revision ? 'skipped' : 'skipped-saved';
      }
      declined.delete(operation);
      await recheck();
      const file = await options.systemCopy(id, source, activeRevision, path, signal).catch(() => {
        throw new Error(t('copyUnavailable'));
      });
      return insert(file);
    }
    throw denied();
  };
}
