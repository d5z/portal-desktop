import { t } from '../locales/portal';
import { contentHash } from './service-record';
import { randomUUID } from 'node:crypto';
import {
  desktopActions,
  siteRules,
  type AppGrant,
  type AppScope,
  type SiteRule,
  type SystemApp,
  type CalendarStatus,
  type DesktopAction,
  type DraftContent,
  type NativeResult,
  type NativeStep,
  type NativeView,
} from '../../shared/devices';

export interface CalendarAccess {
  access(prompt: boolean): Promise<CalendarStatus>;
  settings(): Promise<void>;
  calendars(): Promise<{ zone: string; items: { id: string; label: string }[] }>;
  read(id: string, label: string, day: string, zone: string): Promise<string>;
}
export interface SelectedAccess {
  access(prompt: boolean): Promise<CalendarStatus>;
  settings(): Promise<void>;
  selected(): Promise<{ id: string; label: string }>;
  read(id: string, label: string): Promise<string>;
}
export interface NativePlatform {
  windows?: WindowAccess;
  calendar?: CalendarAccess;
  reminders?: CalendarAccess;
  mail?: SelectedAccess;
  notes?: SelectedAccess;
  contactEmail?: (signal: AbortSignal) => Promise<string | undefined>;
  pickPhoto?: (signal: AbortSignal) => Promise<Exclude<DraftContent, { text: string }> | undefined>;
}
type ControlResult = 'scrolled' | 'clicked' | 'inserted' | 'unverified';
type WaitForFocus = () => Promise<ControlResult | 'paused'>;
export interface WindowAccess {
  list(
    action: DesktopAction,
    signal: AbortSignal,
  ): Promise<{
    labels: string[];
    run(
      index: number,
      view: NativeView,
    ): Promise<DraftContent | ControlResult | 'paused' | 'cancelled' | WaitForFocus>;
  }>;
  control(target: string, pause: () => void, stop: () => void): () => void;
}

function validDay(day: unknown): day is string {
  return (
    typeof day === 'string' &&
    /^\d{4}-\d{2}-\d{2}$/.test(day) &&
    Number.isFinite(Date.parse(day)) &&
    new Date(day).toISOString().slice(0, 10) === day
  );
}

export function appScope(
  source: SystemApp,
  operation: AppScope['operation'],
  id = '',
  label = '',
  day?: string,
  zone?: string,
): AppScope {
  const key = contentHash(JSON.stringify([source, operation, id, label, day, zone]));
  return { key, source, operation, label, day, zone };
}
type GrantAccess = {
  saved: AppGrant[];
  save: (scope: AppScope, rule: SiteRule, signal: AbortSignal) => Promise<void>;
};
export class NativeTask {
  private review?: { token: string; scope: AppScope; key?: string; date?: string };
  private ready(): NativeResult {
    const { action } = this.view;
    const source = action === 'systemCopy' ? this.view.source : desktopActions[action];
    return {
      state: 'ready',
      zone: this.zone,
      targets: [...this.choices].map(([key, { id, label }]) => {
        const rules = this.grants?.saved
          .filter(
            (g) =>
              g.source === source &&
              g.operation === 'read' &&
              g.key === appScope(g.source, 'read', id, label, g.day, this.zone).key,
          )
          .map(({ rule, day }) => ({ rule, day }));
        return rules?.length ? { key, label, rules } : { key, label };
      }),
    };
  }
  private controller = new AbortController();
  private state: NativeResult['state'] | 'initial' | 'busy' = 'initial';
  private choices = new Map<string, { label: string; index: number; id?: string }>();
  private zone?: string;
  private windows?: Awaited<ReturnType<WindowAccess['list']>>;
  private waitForFocus?: WaitForFocus;
  private clearTray?: () => void;
  outcome?: DraftContent | ControlResult | 'copy' | 'configured';
  constructor(
    readonly view: NativeView,
    readonly submission: string,
    private recheck: () => Promise<void>,
    private platform: NativePlatform,
    private grants?: GrantAccess,
  ) {}
  stop() {
    this.controller.abort();
    this.waitForFocus = undefined;
    this.clearTray?.();
    this.clearTray = undefined;
  }
  async step(step: NativeStep, finish: (accepted: boolean) => void): Promise<NativeResult> {
    const { action } = this.view;
    const calendar =
      action === 'calendarDay'
        ? this.platform.calendar
        : action === 'remindersDay'
          ? this.platform.reminders
          : undefined;
    const item =
      action === 'selectedMail'
        ? this.platform.mail
        : action === 'selectedNote'
          ? this.platform.notes
          : undefined;
    const permission = calendar ?? item;
    const source = action === 'systemCopy' ? this.view.source : desktopActions[action];
    const control = source === 'inputControl';
    const picker = action === 'systemCopy' || action === 'pickPhoto' || action === 'contactEmail';
    const only = this.view.permissionOnly;
    const previous = this.state;
    if (step?.kind === 'pause' && control && previous === 'busy' && this.windows) {
      this.stop();
      return { state: 'paused' };
    }
    const allowed =
      step &&
      (only
        ? step.kind === 'configure' &&
          previous === 'initial' &&
          !!this.grants &&
          picker &&
          siteRules.includes(step.rule)
        : (step.kind === 'review' &&
            !!this.grants &&
            ((previous === 'initial' && picker) ||
              (previous === 'ready' && permission && !!step.key && this.choices.has(step.key)))) ||
          ((step.kind === 'confirm' || step.kind === 'back') &&
            previous === 'review' &&
            !!this.review &&
            step.token === this.review.token) ||
          (step.kind === 'list' &&
            (previous === 'initial' ||
              previous === 'paused' ||
              (control && previous === 'noWindows') ||
              (item && (previous === 'ready' || previous === 'unavailable')))) ||
          (step.kind === 'waitForFocus' && previous === 'manual' && !!this.waitForFocus) ||
          (step.kind === 'apply' && previous === 'ready' && this.choices.has(step.key)) ||
          (permission && step.kind === 'settings' && previous === 'denied') ||
          (permission &&
            step.kind === 'check' &&
            (previous === 'waiting' || previous === 'unknown')));
    if (!allowed) throw new Error(t('invalidDesktopAction'));
    this.state = 'busy';
    if (previous === 'paused' || previous === 'unavailable' || previous === 'noWindows') {
      this.controller = new AbortController();
      this.windows = undefined;
    }
    const { signal } = this.controller;
    const check = async () => {
      signal.throwIfAborted();
      await this.recheck();
      signal.throwIfAborted();
    };
    const result = (value: NativeResult) => {
      this.state = value.state;
      return value;
    };
    try {
      await check();
      if (step.kind === 'back') {
        this.review = undefined;
        return result(picker ? { state: 'initial' } : this.ready());
      }
      if (step.kind === 'confirm' || step.kind === 'configure') {
        const scope =
          step.kind === 'confirm'
            ? this.review!.scope
            : appScope(source as SystemApp, action === 'systemCopy' ? 'copy' : 'picker');
        const rule = step.kind === 'configure' ? step.rule : 'allow';
        try {
          const current =
            this.grants!.saved.find((entry) => entry.key === scope.key)?.rule ?? 'ask';
          if (current !== rule) {
            await this.grants!.save(scope, rule, signal);
            if (step.kind === 'confirm')
              this.grants!.saved = [...this.grants!.saved, { ...scope, rule: 'allow' }];
          }
        } catch {
          return result(
            this.review
              ? { state: 'review', token: this.review.token, scope, failed: true }
              : { state: 'initial', failed: true },
          );
        }
        await check();
        if (step.kind === 'configure') {
          this.outcome = 'configured';
          finish(true);
          return result({ state: 'done' });
        }
        const { key, date } = this.review!;
        this.review = undefined;
        step = key ? { kind: 'apply', key, date } : { kind: 'list' };
      }
      if (this.grants && (picker || step.kind === 'apply' || step.kind === 'review')) {
        const key = step.kind === 'apply' || step.kind === 'review' ? step.key : undefined;
        const day = step.kind === 'apply' || step.kind === 'review' ? step.date : undefined;
        const target = key ? this.choices.get(key) : undefined;
        if (
          picker
            ? key !== undefined || day !== undefined
            : !target?.id || (calendar ? !this.zone || !validDay(day) : day !== undefined)
        )
          throw new Error();
        const scope = appScope(
          source as SystemApp,
          action === 'systemCopy' ? 'copy' : picker ? 'picker' : 'read',
          target?.id,
          target?.label,
          day,
          this.zone,
        );
        const old = this.grants.saved.find((entry) => entry.key === scope.key);
        if (old?.rule === 'deny') return result({ state: 'blocked' });
        if (step.kind === 'review') {
          if (old) throw new Error();
          const token = randomUUID();
          this.review = { token, scope, key, date: day };
          return result({ state: 'review', token, scope });
        }
      }
      if (action === 'systemCopy') {
        this.outcome = 'copy';
        finish(true);
        return result({ state: 'done' });
      }
      if (action === 'contactEmail') {
        if (!this.platform.contactEmail) throw new Error();
        const address = await this.platform.contactEmail(signal);
        await check();
        if (address) this.outcome = { text: address };
        finish(!!address);
        return result({ state: 'done' });
      }
      if (action === 'pickPhoto') {
        if (!this.platform.pickPhoto) throw new Error();
        const photo = await this.platform.pickPhoto(signal);
        await check();
        this.outcome = photo;
        finish(!!photo);
        return result({ state: 'done' });
      }
      if (step.kind === 'settings' && permission) {
        await permission.settings();
        return result({ state: 'waiting' });
      }
      if (step.kind === 'apply' || step.kind === 'waitForFocus') {
        let outcome: DraftContent | ControlResult | 'paused';
        if (step.kind !== 'apply') {
          const wait = this.waitForFocus!;
          this.waitForFocus = undefined;
          outcome = await wait();
        } else {
          const target = this.choices.get(step.key)!;
          if (permission) {
            const status = await permission.access(false);
            if (status !== 'granted') return result({ state: status });
            await check();
          }
          if (item) {
            if (!target.id || step.date !== undefined) throw new Error();
            const text = await item.read(target.id, target.label);
            if (typeof text !== 'string' || !text.trim()) throw new Error();
            outcome = { text };
          } else if (calendar) {
            const day = step.date;
            if (!target.id || !this.zone || !validDay(day)) throw new Error();
            const text = await calendar.read(target.id, target.label, day, this.zone);
            outcome = { text };
          } else {
            if (!this.windows || !this.platform.windows) throw new Error();
            if (control)
              this.clearTray = this.platform.windows.control(
                target.label,
                () => this.stop(),
                () => finish(false),
              );
            const value = await this.windows.run(target.index, this.view);
            if (value === 'cancelled') {
              finish(false);
              return result({ state: 'done' });
            }
            if (typeof value === 'function') {
              signal.throwIfAborted();
              this.waitForFocus = value;
              return result({ state: 'manual' });
            }
            outcome = value;
          }
        }
        if (outcome === 'paused') {
          this.stop();
          return result({ state: 'paused' });
        }
        await check();
        this.outcome = outcome;
        finish(true);
        return result({ state: 'done' });
      }
      this.choices.clear();
      if (permission) {
        const status = await permission.access(step.kind === 'list');
        if (status !== 'granted') return result({ state: status });
        await check();
      }
      if (item) {
        const selected = await item.selected();
        if (!selected?.id || !selected.label) throw new Error();
        this.choices.set(randomUUID(), { ...selected, index: 0 });
      } else if (calendar) {
        const { zone, items } = await calendar.calendars();
        this.zone = zone;
        items.forEach((item, index) => this.choices.set(randomUUID(), { ...item, index }));
      } else {
        if (!this.platform.windows || (!control && desktopActions[action] !== 'screenCapture'))
          throw new Error();
        this.windows = await this.platform.windows.list(action, signal);
        this.windows.labels.forEach((label, index) =>
          this.choices.set(randomUUID(), { label, index }),
        );
      }
      await check();
      // Same-name accounts or windows cannot be distinguished safely in this list.
      const labels = new Set<string>();
      const ambiguous = new Set<string>();
      for (const { label } of this.choices.values()) {
        if (labels.has(label)) ambiguous.add(label);
        labels.add(label);
      }
      for (const [key, { label }] of this.choices)
        if (ambiguous.has(label)) this.choices.delete(key);
      if (!this.choices.size) {
        if (!control) throw new Error();
        this.stop();
        return result({ state: 'noWindows' });
      }
      return result(this.ready());
    } catch {
      const paused =
        control && (step.kind === 'apply' || step.kind === 'waitForFocus') && signal.aborted;
      this.stop();
      return result({ state: paused ? 'paused' : 'unavailable' });
    }
  }
}
