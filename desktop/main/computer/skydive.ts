import { statSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Duplex } from 'node:stream';
import { setTimeout as delay } from 'node:timers/promises';
import { t } from '../locales/app';
import { macWindowModule } from '../app/resources';
import { macComputerAccess, requestMacComputerAccess } from './mac-access';

const modifiers = new Map([
  ['shift', 1],
  ['ctrl', 2],
  ['alt', 4],
  ['cmd', 8],
]);
const buttonReleases = new Map([
  ['down', 'up'],
  ['right_down', 'right_up'],
  ['second_down', 'second_up'],
]);
const protectedShortcuts = [
  ['cmd', 'q'],
  ['cmd', 'delete'],
  ['cmd', 'backspace'],
  ['ctrl', 'alt', 'delete'],
  ['shift', 'delete'],
  ['ctrl', 'shift', 'q'],
];

class Denied extends Error {}

function integer(value: unknown, min = 0, max = 0x7fffffff) {
  if (typeof value !== 'number' || !Number.isInteger(value) || value < min || value > max)
    throw new Denied(t('skydiveBlocked'));
  return value;
}

function checkPermissions(request: boolean) {
  const { accessibility, screenRecording } = macComputerAccess();
  const input = macWindowModule().skydiveInputMonitoring(false);
  if (accessibility && screenRecording && input) return;
  if (request) {
    if (!accessibility) requestMacComputerAccess('accessibility');
    else if (!screenRecording) requestMacComputerAccess('screenRecording');
    else macWindowModule().skydiveInputMonitoring(true);
  }
  const missing = [
    !accessibility && t('skydiveAccessibility'),
    !screenRecording && t('skydiveScreen'),
    !input && t('skydiveMonitoring'),
  ].filter(Boolean);
  throw new Denied(t('skydivePermissions', { permissions: missing.join(' / ') }));
}

// One inherited socket per macOS helper. The parent derives the PID, permission
// file and modifier state independently of each request.
export class SkydiveDesktop {
  private readonly marker: string;
  private sequence = 0;
  private turn?: { id: number; timer: NodeJS.Timeout; takeover: boolean; capturing: boolean };
  private readonly keys = new Set<string>();
  private button?: { up: string; x: number; y: number };
  private pasting = false;
  private closed = false;

  constructor(
    private readonly pipe: Duplex,
    private readonly pid: number,
    scope: string,
  ) {
    this.marker = path.join(
      os.homedir(),
      'Library/Preferences/being-skydive',
      'control-' + scope + '.enabled',
    );
    // At most 4000 Unicode characters per paste, including JSON surrogate escapes.
    let pending = '';
    pipe.setEncoding('utf8').on('data', (data: string) => {
      pending += data;
      let end;
      while ((end = pending.indexOf('\n')) >= 0) {
        if (end > 50000 || !this.receive(pending.slice(0, end))) return this.close();
        pending = pending.slice(end + 1);
      }
      if (pending.length > 50000) this.close();
    });
    pipe.once('end', () => this.close());
    pipe.once('error', () => this.close());
    pipe.once('close', () => this.close());
  }

  private receive(line: string) {
    let request;
    try {
      request = JSON.parse(line);
    } catch {
      return false;
    }
    if (!Number.isSafeInteger(request?.id) || request.id <= 0 || typeof request.op !== 'string')
      return false;
    const id = request.id;
    void this.execute(request).then(
      (result) => this.send({ id, result: result ?? null }),
      (error) => {
        if (this.turn && request.turn === this.turn.id) this.release();
        this.send({
          id,
          error: error instanceof Denied ? error.message : t('skydiveDeviceError'),
        });
      },
    );
    return true;
  }

  private send(value: object) {
    if (!this.closed) this.pipe.write(JSON.stringify(value) + '\n');
  }

  private async execute(message: Record<string, unknown>) {
    const { op, turn } = message;
    if (this.closed) return;
    if (op === 'authorize' || op === 'check') {
      if (this.turn) throw new Denied(t('skydiveBusy'));
      return checkPermissions(op === 'authorize');
    }
    if (op === 'disarm' || op === 'release') {
      if (this.turn && turn === this.turn.id) {
        if (op === 'disarm') this.disarm();
        else this.release();
      }
      return;
    }
    if (!statSync(this.marker, { throwIfNoEntry: false })?.isFile()) {
      this.disarm();
      throw new Denied(t('skydiveDisabled'));
    }
    const native = macWindowModule();
    if (op === 'arm') {
      if (this.turn) throw new Denied(t('skydiveBusy'));
      checkPermissions(false);
      const id = ++this.sequence;
      const timer = setInterval(() => {
        if (native.skydiveEscape()) {
          this.disarm();
          this.send({ escape: id });
        }
      }, 8);
      this.turn = { id, timer, takeover: false, capturing: false };
      return id;
    }
    const current = this.turn;
    if (!current || current.id !== turn) throw new Denied(t('skydiveStopped'));
    if (op === 'display') return native.skydiveDisplay();
    // Intent recognition needs a screenshot before a task has taken over the desktop.
    if (op === 'capture') {
      if (current.capturing) throw new Denied(t('skydiveBlocked'));
      current.capturing = true;
      try {
        const image = await native.skydiveCapture(
          this.pid,
          integer(message.left),
          integer(message.top),
          integer(message.width, 1),
          integer(message.height, 1),
          integer(message.maxWidth, 1, 4096),
          integer(message.quality, 1, 100),
        );
        if (this.turn !== current) throw new Denied(t('skydiveStopped'));
        return image.toString('base64');
      } finally {
        current.capturing = false;
      }
    }
    if (op === 'takeover') {
      current.takeover = true;
      return;
    }
    if (!current.takeover || this.pasting) throw new Denied(t('skydiveBlocked'));
    if (op === 'pointer') {
      const { kind } = message;
      if (typeof kind !== 'string') throw new Denied(t('skydiveBlocked'));
      const x = integer(message.x);
      const y = integer(message.y);
      const up = buttonReleases.get(kind);
      if (this.button) {
        if (kind === 'up' && x === this.button.x && y === this.button.y)
          return this.releaseButton();
        if (kind !== 'drag' || this.button.up !== 'up') throw new Denied(t('skydiveBlocked'));
      } else if (!up && kind !== 'move' && kind !== 'scroll') {
        throw new Denied(t('skydiveBlocked'));
      }
      const dx = kind === 'scroll' ? integer(message.dx, -30, 30) : 0;
      const dy = kind === 'scroll' ? integer(message.dy, -30, 30) : 0;
      native.skydivePointer(kind, x, y, dx, dy, this.flags());
      if (up || kind === 'drag') this.button = { up: up ?? 'up', x, y };
      return;
    }
    if (op === 'key') {
      const { key, down } = message;
      if (typeof key !== 'string' || typeof down !== 'boolean')
        throw new Denied(t('skydiveBlocked'));
      return this.key(key, down);
    }
    if (op === 'paste') {
      const { text } = message;
      if (
        typeof text !== 'string' ||
        !text ||
        text.includes('\0') ||
        Array.from(text).length > 4000 ||
        this.keys.size ||
        !native.skydiveCanType(this.pid)
      )
        throw new Denied(t('skydiveBlocked'));
      this.pasting = true;
      try {
        native.skydivePasteboard(text);
        this.key('cmd', true);
        this.key('v', true);
        this.key('v', false);
        this.key('cmd', false);
        await delay(120);
      } finally {
        if (this.turn === current) this.restorePasteboard();
      }
      return;
    }
    throw new Denied(t('skydiveBlocked'));
  }

  private flags() {
    let flags = 0;
    for (const key of this.keys) flags |= modifiers.get(key) ?? 0;
    return flags;
  }

  private key(key: string, down: boolean) {
    const native = macWindowModule();
    if (down) {
      // Hold renewals and clicks can require another key-down before the single key-up.
      if (!native.skydiveCanType(this.pid)) throw new Denied(t('skydiveFocus'));
      if (protectedShortcuts.some((combo) => combo.every((k) => k === key || this.keys.has(k))))
        throw new Denied(t('skydiveShortcut'));
      native.skydiveKey(key, true, this.flags() | (modifiers.get(key) ?? 0));
      this.keys.add(key);
    } else if (this.keys.delete(key)) {
      native.skydiveKey(key, false, this.flags());
    }
  }

  private releaseButton() {
    if (!this.button) return;
    const { up, x, y } = this.button;
    this.button = undefined;
    macWindowModule().skydivePointer(up, x, y, 0, 0, this.flags());
  }

  private restorePasteboard() {
    if (!this.pasting) return;
    this.pasting = false;
    macWindowModule().skydivePasteboard(null);
  }

  private release() {
    // Never let one failed native release prevent the rest, including on pipe loss.
    const actions = Array.from(this.keys)
      .reverse()
      .map((key) => () => this.key(key, false));
    if (this.button) actions.unshift(() => this.releaseButton());
    if (this.pasting) actions.push(() => this.restorePasteboard());
    for (const action of actions) {
      try {
        action();
      } catch {
        console.warn('Being could not release a beingdive input resource.');
      }
    }
  }

  private disarm() {
    if (!this.turn) return;
    clearInterval(this.turn.timer);
    this.turn = undefined;
    this.release();
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    this.disarm();
    this.pipe.destroy();
  }
}
