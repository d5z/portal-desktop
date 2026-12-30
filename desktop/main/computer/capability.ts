import { maxComputerResponse } from '../../shared/capabilities/limits';
import { localizedLabels } from '../../shared/i18n';
import { computerTool } from '../../shared/security';
import { setTimeout as delay } from 'node:timers/promises';
import type { InvocationContext } from '../capabilities/runtime';
import type { ToolApproval } from '../chat/tool-approval';
import {
  ComputerError,
  type ComputerDriver,
  type ComputerSnapshot,
  type ComputerResult,
} from './driver';
import {
  computerCapability,
  pidSelectorPrefix,
  type ComputerStep,
  type RunComputer,
} from './operations';
import { computerBatch, inheritBatchWindow, sameWindow, selector } from './batch';
import type { ComputerPreview } from './preview';
import { t } from '../locales/chat';

function failure(error: string, message?: string) {
  return new Error(JSON.stringify({ error, message, retryable: false }));
}

type Source = Pick<InvocationContext, 'endpoint' | 'generation' | 'sceneId' | 'taskId'>;

interface ComputerApprovalScope {
  input?(endpoint: string, sceneId: string): AbortSignal | undefined;
  turn(endpoint: string, sceneId: string): AbortSignal | undefined;
}

const actionLabels: Readonly<Record<string, string>> = localizedLabels({
  'computer.observe': () => t('computerObserve'),
  'computer.screenshot': () => t('computerScreenshot'),
  'computer.wait': () => t('computerWait'),
  'computer.click': () => t('computerClick'),
  'computer.action': () => t('computerAction'),
  'computer.set-value': () => t('computerSetValue'),
  'computer.scroll': () => t('computerScroll'),
  'computer.focus': () => t('computerFocus'),
  'computer.launch': () => t('computerLaunch'),
  'computer.type': () => t('computerType'),
  'computer.paste': () => t('computerPaste'),
  'computer.key': () => t('computerKey'),
  'computer.hotkey': () => t('computerHotkey'),
  'computer.drag': () => t('computerDrag'),
});

function approvalApp(app: unknown) {
  if (typeof app !== 'string') return;
  const name = app.trim();
  // Only macOS uses a case-sensitive prefix. Linux also accepts a bare PID.
  const selector = process.platform === 'darwin' ? name : name.toLowerCase();
  const prefixed = selector.startsWith(pidSelectorPrefix);
  if (!prefixed && process.platform !== 'linux') return name;
  const pid = prefixed ? selector.slice(pidSelectorPrefix.length) : selector;
  return /^\d+$/.test(pid) ? t('computerSelectedApp') : name;
}

const modifierNames = new Set([
  'alt',
  'cmd',
  'cmdorctrl',
  'command',
  'commandorcontrol',
  'control',
  'ctrl',
  'meta',
  'option',
  'shift',
  'super',
  'win',
]);

// Normalize once before approval. The same chord is checked by policy, shown
// to the user and sent to the target. A trailing ++ means the literal plus key.
function keySpec(value: string, kind: 'key' | 'hotkey' | 'modifiers') {
  const invalid = () =>
    failure(
      'invalid_parameter',
      {
        key: 'Use a single key such as Return or +. Use computer.hotkey for combinations.',
        hotkey: 'Use modifiers and one key, for example CmdOrCtrl+A.',
        modifiers: 'Use one to four click modifiers, for example CmdOrCtrl+Shift.',
      }[kind],
    );
  if (/(?![\t\n\r])[\p{Cc}\p{Cf}]|[^\S \t\n\r]/u.test(value)) throw invalid();
  const chord = value.trim().replace(/\s*\+\s*/g, '+');
  const parts = chord === '+' ? ['+'] : chord.split('+');
  if (chord.endsWith('++')) parts.splice(-2, 2, '+');
  if (parts.includes('')) throw invalid();
  if (kind === 'key') {
    if (parts.length !== 1) throw invalid();
    return chord;
  }
  const modifiers = [];
  const keys = [];
  for (const part of parts) {
    const name = part.toLowerCase().replace(/[\s_-]/g, '');
    if (modifierNames.has(name)) modifiers.push(name);
    else keys.push(part);
  }
  if (
    !modifiers.length ||
    (kind === 'modifiers' ? keys.length || modifiers.length > 4 : keys.length !== 1)
  )
    throw invalid();
  return [...modifiers, ...keys].join('+');
}

function systemShortcut(key: string) {
  const parts = new Set(key.toLowerCase().split('+'));
  const has = (...keys: string[]) => keys.some((name) => parts.has(name));
  const command = has('win', 'super', 'meta', 'cmd', 'command');
  const primary = has('cmdorctrl', 'commandorcontrol');
  const alt = has('alt', 'option') || (process.platform === 'linux' && has('meta'));
  const escape = has('esc', 'escape');
  if (process.platform === 'darwin')
    return (
      (command || primary) &&
      (has('q') || (alt && escape) || (has('shift') && has('delete', 'backspace')))
    );
  if ((command && has('l')) || (alt && has('f4'))) return true;
  const control = primary || has('ctrl', 'control');
  if (process.platform === 'win32') return control && has('shift') && escape;
  const name = key
    .split('+')
    .at(-1)!
    .toLowerCase()
    .replace(/^xf86_?/, '');
  if (
    /^(?:\d.+|u[0-9a-f]+|poweroff|powerdown|logoff|sleep|suspend|hibernate|standby|screensaver|switch_vt_(?:[1-9]|1[0-2])|terminate_server)$/.test(
      name,
    )
  )
    return true;
  return (
    control &&
    (has('q') ||
      (alt &&
        (has('delete', 'backspace', 'l', 'l1', 'l2') ||
          [...parts].some((part) => /^f([1-9]|1[0-2])$/.test(part)))))
  );
}

function checkedInput(operation: string, input: Record<string, unknown>) {
  if (operation === 'computer.click' && typeof input.modifiers === 'string')
    input = { ...input, modifiers: keySpec(input.modifiers, 'modifiers') };
  if (operation === 'computer.hotkey' || operation === 'computer.key')
    input = {
      ...input,
      key: keySpec(String(input.key), operation === 'computer.key' ? 'key' : 'hotkey'),
    };
  if (
    (operation === 'computer.hotkey' || operation === 'computer.key') &&
    !input.allow_system_shortcut &&
    systemShortcut(String(input.key))
  )
    throw failure(
      'system_shortcut_blocked',
      'This shortcut may close the app, delete data or end the session. Only set allow_system_shortcut when the user explicitly asked for this exact shortcut.',
    );

  return input;
}

function matching(snapshot: ComputerSnapshot, query: string) {
  const needle = query.toLowerCase();
  return snapshot.elements.filter((element) =>
    [element.name, element.role, element.value].some((value) =>
      value?.toLowerCase().includes(needle),
    ),
  );
}

function serialize(
  result: ComputerResult,
  input: Record<string, unknown> & { steps?: ComputerStep[] },
  prior?: ComputerSnapshot,
) {
  const next = result.snapshot;
  if (!next) return JSON.stringify(result);
  if (input.query && next.matchedCount === undefined)
    next.elements = matching(next, String(input.query));
  if (typeof input.max_elements === 'number' && next.elements.length > input.max_elements) {
    next.elements.length = input.max_elements;
    next.truncated = true;
    next.nextOffset = Number(input.offset ?? 0) + next.elements.length;
  }
  // Pi budgets the JSON string again inside a model message. Cut only between
  // controls so every returned cursor and every issued control stays usable.
  const image = input.steps?.at(-1)?.input ?? input;
  const limit =
    image.screenshot_scale !== undefined || image.screenshot_max_edge !== undefined
      ? maxComputerResponse
      : 256_000;
  const encode = (value: ComputerResult) => {
    const wire = JSON.stringify(value);
    if (Buffer.byteLength(wire) > limit) return;
    const text = JSON.stringify({ ...value, screenshot: undefined });
    if (Buffer.byteLength(JSON.stringify(text)) <= 120 * 1024) return wire;
  };
  if (
    (input.changes_only ?? !!result.action) &&
    prior &&
    next.elements.length &&
    prior.rootElement === next.rootElement &&
    prior.offset === next.offset &&
    !input.query
  ) {
    const current = new Set(next.elements.map((item) => item.index));
    const kept = prior.elements.filter((item) => current.has(item.index));
    const removedIndexes = prior.elements
      .filter((item) => !current.has(item.index))
      .map((item) => item.index);
    // Deletions can be applied to a known baseline. A new, reordered or reparented
    // control needs the full page so the caller can determine its location.
    if (
      kept.length === next.elements.length &&
      kept.every(
        (item, i) =>
          item.index === next.elements[i].index &&
          item.parent === next.elements[i].parent &&
          item.role === next.elements[i].role,
      )
    ) {
      const changes = next.elements.filter(
        (item, i) => JSON.stringify(item) !== JSON.stringify(kept[i]),
      );
      if (
        JSON.stringify([changes, removedIndexes]).length <=
        JSON.stringify(next.elements).length / 2
      ) {
        const diff = encode({
          ...result,
          snapshot: {
            ...next,
            treeDiff: true,
            baseSnapshotId: prior.id,
            removedIndexes,
            changed: changes.length,
            added: 0,
            removed: removedIndexes.length,
            elements: changes,
          },
        });
        if (diff) return diff;
      }
    }
  }
  let response = encode(result);
  while (!response && next.elements.length > 1) {
    next.elements.length = Math.floor(next.elements.length / 2);
    next.truncated = true;
    next.nextOffset = (next.offset ?? Number(input.offset ?? 0)) + next.elements.length;
    response = encode(result);
  }
  if (!response) throw failure('computer_response_too_large', 'Observe without a screenshot.');
  return response;
}

// A single serialized desktop input stream. Each window retains its own
// latest observation, bound to the original authenticated caller and task.
export class PortalComputer {
  private pending?: {
    endpoint: string;
    taskId?: string;
    controller: AbortController;
  };
  // The empty key is the single foreground conversation. Pi supplies a distinct
  // trusted task ID for each execution, including retries and continuations.
  private readonly approvalsByCaller = new Map<string, Source & { turn?: AbortSignal }>();
  private readonly observations = new Map<
    string,
    Source & { snapshot: ComputerSnapshot; expires: number }
  >();
  private expiry?: ReturnType<typeof setTimeout>;

  constructor(
    private driver: Pick<ComputerDriver, 'call' | 'close'>,
    private approvals: Pick<ToolApproval, 'confirm' | 'followsPortal'>,
    private current: (source: Source) => boolean,
    private canExecute: () => boolean,
    private preview?: ComputerPreview,
    private scope?: ComputerApprovalScope,
  ) {}

  revokeApprovals() {
    this.approvalsByCaller.clear();
  }

  // A scene may still be busy with another task after this one finishes.
  endTask(endpoint: string, taskId: string) {
    if (this.pending?.endpoint === endpoint && this.pending.taskId === taskId)
      this.pending.controller.abort();
    if (this.approvalsByCaller.get(taskId)?.endpoint === endpoint)
      this.approvalsByCaller.delete(taskId);
    for (const [id, entry] of this.observations)
      if (entry.endpoint === endpoint && entry.taskId === taskId) this.observations.delete(id);
    this.preview?.endTask(endpoint, taskId);
  }

  close() {
    this.revokeApprovals();
    this.releaseDriver();
  }

  // Driver failures and snapshot expiry do not end the user's conversation.
  private releaseDriver() {
    this.preview?.close();
    clearTimeout(this.expiry);
    this.observations.clear();
    this.pending?.controller.abort();
    this.driver.close();
  }

  private scheduleRelease() {
    this.expiry = setTimeout(() => {
      if (this.preview?.watchingTurn) this.scheduleRelease();
      else this.releaseDriver();
    }, 120000);
    this.expiry.unref();
  }

  capability() {
    return computerCapability(this.run);
  }

  private async observe(input: Record<string, unknown>, signal: AbortSignal) {
    if (process.platform !== 'darwin' && typeof input.window_index === 'number') {
      const { window_index, ...rest } = input;
      const { windows } = await this.driver.call('computer.windows', { app: input.app }, signal);
      signal.throwIfAborted();
      const selected = windows?.[window_index];
      if (!selected)
        throw new ComputerError(
          'window_not_found',
          'Choose a window from computer.windows.',
          'computer.observe',
        );
      input = { ...rest, window_id: selected.id };
    }
    const result = await this.driver.call('computer.observe', input, signal);
    if (input.snapshot_id !== undefined && result.snapshot?.rootElement !== input.element)
      throw failure(
        'subtree_unavailable',
        'The driver did not return the requested subtree. Observe the selected window again.',
      );
    return result;
  }

  // Only poll observations. Once a window is found, never follow a focus change
  // into a different window while waiting for its contents.
  private async wait(
    input: Record<string, unknown>,
    signal: AbortSignal,
    onTarget: (snapshot: ComputerSnapshot) => void,
  ) {
    const { condition, app, query, timeout_ms = 10000 } = input;
    const started = Date.now();
    const summary = () => ({ kind: condition, value: query, elapsedMs: Date.now() - started });
    let lastSeen = 'No matching window yet.';
    const deadline = AbortSignal.timeout(Number(timeout_ms));
    const active = AbortSignal.any([signal, deadline]);
    const target: Record<string, unknown> = {
      app,
      window_id: input.window_id,
      query,
      screenshot: false,
    };
    if (input.window_index !== undefined) target.window_index = input.window_index;
    while (!active.aborted) {
      try {
        if (condition === 'window-title') {
          const { windows } = await this.driver.call('computer.windows', { app }, active);
          const found = windows?.filter(
            (window, index) =>
              (target.window_index == null || index === target.window_index) &&
              (target.window_id == null || window.id === target.window_id) &&
              window.title.toLowerCase().includes(String(query).toLowerCase()),
          );
          if (found?.length) return { windows: found, wait: summary() };
          lastSeen = 'No listed window matched the title.';
        } else {
          const result = await this.observe(target, active);
          if (!result.snapshot) throw failure('invalid_snapshot');
          const snapshot = result.snapshot;
          if (!active.aborted) onTarget(snapshot);
          target.app = pidSelectorPrefix + snapshot.app.pid;
          target.window_id = snapshot.window.id;
          delete target.window_index;
          const found =
            snapshot.matchedCount === undefined
              ? matching(snapshot, String(query))
              : snapshot.elements;
          if (
            found.length &&
            (condition === 'text' ||
              (!snapshot.scanTruncated &&
                (snapshot.allMatchesEnabled ??
                  (!snapshot.nextOffset && found.every((item) => item.enabled !== false)))))
          )
            return { ...result, wait: summary() };
          lastSeen = snapshot.scanTruncated
            ? 'The control scan was incomplete. Narrow the target.'
            : found.length
              ? 'A matching control is disabled.'
              : 'No matching control was found.';
        }
        await delay(250, undefined, { signal: active });
      } catch (error) {
        if (active.aborted) break;
        if (
          !(error instanceof ComputerError) ||
          !['app_not_found', 'window_not_found', 'window_stale'].includes(error.code)
        )
          throw error;
        lastSeen = error.code;
        await delay(250, undefined, { signal: active }).catch(() => {});
      }
    }
    signal.throwIfAborted();
    throw failure(
      'wait_timeout',
      'The wait condition was not met within ' + timeout_ms + ' ms. ' + lastSeen,
    );
  }

  private run: RunComputer = async (operation, effect, input, context) => {
    const { endpoint, sceneId, generation, taskId } = context;
    if ((context.caller === 'subagent') !== Boolean(taskId)) throw failure('invalid_caller');
    if (!sceneId || !this.current(context)) throw failure('inactive_scene');
    if (this.pending) throw failure('computer_busy', 'Wait for the current call to finish.');
    // The native preflight decides when an action needs focus. Only an
    // app-level read can explicitly request reopening a missing window.
    const mayReopen =
      process.platform === 'darwin' &&
      (operation === 'computer.observe' || operation === 'computer.screenshot') &&
      input.foreground === true &&
      input.app !== undefined &&
      input.window_id === undefined &&
      input.window_index === undefined &&
      input.snapshot_id === undefined;
    if (process.platform === 'darwin') {
      if (input.activate) input = { ...input, activate: false };
      if (input.foreground && !mayReopen) input = { ...input, foreground: false };
    }
    const now = Date.now();
    for (const [id, entry] of this.observations)
      if (entry.expires <= now) this.observations.delete(id);
    const prior = this.observations.get(String(input.snapshot_id));
    const snapshot = prior?.snapshot;
    const control = snapshot?.elements.find((item) => item.index === input.element);
    const parentRead =
      operation === 'computer.observe' &&
      typeof input.element === 'number' &&
      (snapshot?.subtreeRoots?.includes(input.element) ||
        snapshot?.elements.some(
          (item) =>
            item.parent === input.element ||
            item.ancestors?.some((parent) => parent.index === input.element),
        ));
    if (
      input.snapshot_id !== undefined &&
      (!prior ||
        prior.endpoint !== endpoint ||
        prior.generation !== generation ||
        prior.sceneId !== sceneId ||
        prior.taskId !== taskId ||
        !snapshot ||
        snapshot.id !== input.snapshot_id ||
        (input.element !== undefined && !control && !parentRead) ||
        [input.from_element, input.to_element].some(
          (index) => index !== undefined && !snapshot.elements.some((item) => item.index === index),
        ))
    )
      throw failure('stale_snapshot', 'Read the requested window again with computer.observe.');
    if (effect === 'execute' && control?.enabled === false && input.action !== 'AXScrollToVisible')
      throw failure('element_disabled');
    if (operation === 'computer.action' && !control?.actions?.includes(String(input.action)))
      throw failure('unsupported_action');
    const steps =
      operation === 'computer.batch'
        ? (input.steps as ComputerStep[]).map(({ operation, input }) => ({
            operation,
            input: checkedInput(operation, input),
          }))
        : undefined;
    if (steps) inheritBatchWindow(steps, snapshot);
    input = steps ? { ...input, steps } : checkedInput(operation, input);
    if (operation === 'computer.observe' && snapshot && input.element === undefined) {
      const { snapshot_id, ...rest } = input;
      input = { ...rest, ...selector(snapshot) };
    }

    const inputScope = taskId ? undefined : this.scope?.input?.(endpoint, sceneId);
    inputScope?.throwIfAborted();
    const followsPortal = () => this.approvals.followsPortal(taskId);
    const turn = taskId ? undefined : this.scope?.turn(endpoint, sceneId);
    const owner = { endpoint, generation, sceneId, taskId, turn };
    const previewsWindow =
      process.platform === 'darwin' &&
      (snapshot !== undefined ||
        steps !== undefined ||
        operation === 'computer.observe' ||
        operation === 'computer.screenshot' ||
        operation === 'computer.launch' ||
        operation === 'computer.wait');
    const caller = taskId ?? '';
    const grant = this.approvalsByCaller.get(caller);
    const eligible = followsPortal() && Boolean(taskId || turn);
    const granted =
      eligible &&
      grant?.endpoint === endpoint &&
      grant.generation === generation &&
      grant.sceneId === sceneId &&
      grant.turn === turn;
    if (!granted || context.fullAccess) this.approvalsByCaller.delete(caller);
    const pending = new AbortController();
    this.pending = {
      endpoint,
      taskId,
      controller: pending,
    };
    const signals = [context.signal, pending.signal];
    if (inputScope) signals.push(inputScope);
    if (turn && (!context.fullAccess || steps)) signals.push(turn);
    const signal = AbortSignal.any(signals);
    try {
      let allowTurn = false;
      if (!context.fullAccess && !granted && operation !== 'computer.status') {
        let message = effect === 'read' ? t('computerShareControls') : t('computerPerformAction');
        if (operation === 'computer.apps') message = t('computerApps');
        else if (operation === 'computer.windows') message = t('computerWindows');
        else if (operation === 'computer.permissions') message = t('computerPermissionRequest');
        else if (process.platform === 'darwin' && operation === 'computer.launch')
          message = t('computerBackgroundLaunch');
        else if (mayReopen) message = t('computerOpenWindow');
        else if (steps)
          message = steps.some((step) => step.operation !== 'computer.observe')
            ? t('computerBatchActions')
            : t('computerBatchRead');
        else if (input.foreground || input.activate) message = t('computerForeground');
        else if (process.platform === 'darwin' && snapshot && effect === 'execute')
          message = t('computerAutomaticFocus');
        const content = operation === 'computer.set-value' ? input.value : input.text;
        const approved = await this.approvals.confirm({
          tool: computerTool,
          allowTurn: eligible
            ? () => {
                allowTurn = true;
              }
            : undefined,
          title: t('computerControl'),
          preview:
            content === ''
              ? t('computerClearField')
              : typeof content === 'string'
                ? t('computerInputPreview', { content: content.replaceAll('\r\n', '\n') })
                : undefined,
          message: [
            [
              actionLabels[operation],
              snapshot?.app.name || approvalApp(input.app),
              snapshot?.window.title,
              control?.name,
              input.key,
            ]
              .filter(Boolean)
              .join(' · '),
            message,
            steps
              ?.map(({ operation, input }, i) =>
                [
                  String(i + 1) + '.',
                  actionLabels[operation],
                  approvalApp(input.app),
                  input.match,
                  input.key,
                  operation === 'computer.observe' && input.foreground && t('computerOpenWindow'),
                ]
                  .filter(Boolean)
                  .join(' '),
              )
              .join('\n'),
            input.screenshot && t('computerShareScreenshot'),
            previewsWindow && t('computerLivePreview'),
            input.clipboard && t('computerClipboard'),
            input.allow_system_shortcut && t('computerSystemShortcut'),
          ]
            .filter(Boolean)
            .join('\n'),
          detail: JSON.stringify(
            {
              operation,
              taskId,
              app: snapshot?.app,
              window: snapshot?.window,
              control: control && { role: control.role, name: control.name },
              input,
            },
            null,
            2,
          ),
          sceneId,
          taskId,
          conversation: { endpoint, sceneId },
          signal,
        });
        if (!approved) throw failure('approval_denied');
      }
      signal.throwIfAborted();
      if (!this.current(context)) throw failure('inactive_scene');
      if (effect === 'execute' && !this.canExecute()) throw failure('execution_disabled');
      if (allowTurn) {
        if (!followsPortal() || (turn && this.scope?.turn(endpoint, sceneId) !== turn))
          throw failure('approval_expired');
        this.approvalsByCaller.set(caller, { endpoint, generation, sceneId, taskId, turn });
      }
      this.preview?.begin(owner);
      if (previewsWindow && snapshot) this.preview?.show(owner, snapshot);
      // Once sent, an input may already have taken effect even if its reply is lost.
      if (snapshot) this.observations.delete(snapshot.id);
      clearTimeout(this.expiry);
      let result: ComputerResult;
      if (steps) {
        const check = () => {
          signal.throwIfAborted();
          if (!this.current(context)) throw failure('inactive_scene');
          if (effect === 'execute' && !this.canExecute()) throw failure('execution_disabled');
        };
        result = await computerBatch(
          steps,
          snapshot,
          input.screenshot === true,
          signal,
          async (name, args) => {
            check();
            const response =
              name === 'computer.observe'
                ? await this.observe(args, signal)
                : await this.driver.call(name, args, signal);
            check();
            return response;
          },
          (next) => {
            for (const [id, entry] of this.observations)
              if (sameWindow(entry.snapshot, next)) this.observations.delete(id);
            if (previewsWindow) this.preview?.show(owner, next);
          },
        );
      } else if (operation === 'computer.wait')
        result = await this.wait(input, signal, (target) => {
          if (previewsWindow && this.current(context)) this.preview?.show(owner, target);
        });
      else if (operation === 'computer.screenshot' || operation === 'computer.observe')
        result = await this.observe(input, signal);
      else result = await this.driver.call(operation, input, signal);
      signal.throwIfAborted();
      if (!this.current(context)) throw failure('inactive_scene');
      if (operation === 'computer.screenshot' && !result.screenshot)
        throw failure(
          'screenshot_unavailable',
          result.screenshotStatus?.message ??
            'Check screen capture permissions or use computer.observe with screenshot:false.',
        );
      if (result.action?.verification?.reason === 'value_mismatch')
        throw failure(
          'verification_failed',
          'The control did not retain the requested value. Inspect it before continuing.',
        );
      if (result.action && !result.action.verification && !result.action.verified) {
        const reason =
          result.action.path === 'synthetic'
            ? 'synthetic_input'
            : result.action.path === 'clipboard'
              ? 'clipboard_paste'
              : 'accessibility_action_unasserted';
        result.action.verification = { state: 'unverified', reason };
      }
      const next = result.snapshot;
      let baseline = snapshot;
      if (next) {
        if (snapshot && !sameWindow(snapshot, next))
          throw failure(
            'window_changed',
            'The input may have been delivered. Check the target before continuing.',
          );
        for (const [id, entry] of this.observations) {
          const sameTarget = sameWindow(entry.snapshot, next);
          if (
            sameTarget &&
            entry.endpoint === endpoint &&
            entry.generation === generation &&
            entry.sceneId === sceneId &&
            entry.taskId === taskId
          )
            baseline = entry.snapshot;
          if (sameTarget) this.observations.delete(id);
        }
        if (this.observations.size >= 32)
          this.observations.delete(this.observations.keys().next().value!);
        this.observations.set(next.id, {
          endpoint,
          generation,
          sceneId,
          taskId,
          snapshot: next,
          expires: Date.now() + 120000,
        });
      }
      const { previewWindowId } = result;
      delete result.previewWindowId;
      const response = serialize(result, input, steps ? undefined : baseline);
      if (next) {
        this.preview?.show(owner, next, input.screenshot ? result.screenshot : undefined);
      } else if (operation === 'computer.launch' && previewsWindow) {
        if (result.app && previewWindowId)
          this.preview?.show(owner, { app: result.app, window: { id: previewWindowId } });
        else this.preview?.close();
      }
      this.scheduleRelease();
      return response;
    } catch (error) {
      if (
        error instanceof ComputerError &&
        // A failed lookup may be a window still opening. Keep the app's AX
        // initialization and other window snapshots, without replaying input.
        [
          'snapshot_stale',
          'window_stale',
          'window_changed',
          'window_not_found',
          'focus_changed',
          'target_changed',
        ].includes(error.code)
      ) {
        if (error.code !== 'focus_changed' && error.code !== 'snapshot_stale')
          this.preview?.close();
        this.scheduleRelease();
      } else this.releaseDriver();
      throw error;
    } finally {
      this.pending = undefined;
    }
  };
}
