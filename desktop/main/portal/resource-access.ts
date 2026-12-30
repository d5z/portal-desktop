import { randomUUID } from 'node:crypto';
import { realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { ApprovalPrompt } from '../chat/tool-approval';
import type { AccessDuration, LocationGrant, LocationLevel } from '../../shared/security';
import { t } from '../locales/chat';

type Rule = LocationGrant & { identity: string; scope: string; restricted: number };
type Owner = { subject: string; workspace: string; full: boolean; allowExec: boolean };
type Context = { turn?: AbortSignal; task?: string };

function inside(root: string, file: string) {
  const rel = path.relative(root, file);
  return !path.isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + path.sep);
}

// Bind grants to the actual object. A proposed directory is provisional until creation succeeds.
async function locate(file: string, folder = false) {
  let base = file;
  for (;;) {
    try {
      const resolved = await realpath(base);
      const info = await stat(resolved, { bigint: true });
      const suffix = path.relative(base, file);
      const label = path.join(resolved, suffix);
      return {
        path: label,
        folder: suffix ? folder : info.isDirectory(),
        identity: JSON.stringify([String(info.dev), String(info.ino), suffix]),
        exists: !suffix,
      };
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT' || path.dirname(base) === base)
        throw error;
      base = path.dirname(base);
    }
  }
}

export class ResourceAccess {
  private db?: DatabaseSync;
  private revision = 0;
  private queue = Promise.resolve();
  private waiting = new Set<{
    subject: string;
    taskId: string;
    since: number;
    signal: AbortSignal;
  }>();
  private transient = new Map<string, Rule[]>();
  private delegated = new Map<string, string>();
  private turns = new WeakMap<AbortSignal, string>();
  constructor(
    private directory: string,
    private owner: () => Owner | undefined,
    private confirm: (input: ApprovalPrompt) => Promise<boolean>,
    private context: (input: ApprovalPrompt) => Promise<Context>,
  ) {}
  private current() {
    const owner = this.owner();
    if (!owner) throw new Error(t('approvalCancelled'));
    return owner;
  }
  private database() {
    if (!this.db) {
      this.db = new DatabaseSync(path.join(this.directory, 'location-grants.sqlite'));
      this.db.exec(`CREATE TABLE IF NOT EXISTS locations (
    subject TEXT,scope TEXT,id TEXT PRIMARY KEY,path TEXT,folder INTEGER,identity TEXT,level TEXT,restricted INTEGER,
    UNIQUE(subject,scope,path))`);
    }
    return this.db;
  }
  private rules(subject: string, scope = '') {
    return this.database()
      .prepare(
        'SELECT id,path,folder,identity,scope,level,restricted FROM locations WHERE subject=? AND scope=?',
      )
      .all(subject, scope)
      .map((row) => ({ ...row, folder: !!row.folder })) as Rule[];
  }
  private save(subject: string, rule: Rule) {
    this.database()
      .prepare('INSERT OR REPLACE INTO locations VALUES(?,?,?,?,?,?,?,?)')
      .run(
        subject,
        rule.scope,
        rule.id,
        rule.path,
        Number(rule.folder),
        rule.identity,
        rule.level,
        rule.restricted,
      );
  }
  list(): LocationGrant[] {
    return this.rules(this.current().subject).map(({ id, path, folder, level }) => ({
      id,
      path,
      folder,
      level,
    }));
  }
  async set(file: string, level: 'read' | 'write', id?: string) {
    const { subject } = this.current();
    const target = await locate(file);
    if (subject !== this.current().subject || !target.exists) throw new Error(t('accessChanged'));
    this.save(subject, {
      ...target,
      level,
      scope: '',
      restricted: Number(level === 'read'),
      id: id ?? randomUUID(),
    });
    this.invalidate(subject, target.path);
  }
  async edit(id: string, level?: 'read' | 'write') {
    const { subject } = this.current();
    const rule = this.rules(subject).find((r) => r.id === id);
    if (!rule) throw new Error(t('accessChanged'));
    if (level) return this.set(rule.path, level, id);
    this.database().prepare('DELETE FROM locations WHERE id=? AND subject=?').run(id, subject);
    this.invalidate(subject, rule.path);
  }
  private invalidate(subject: string, file: string) {
    this.revision++;
    const affected = (rule: Rule) => inside(file, rule.path) || inside(rule.path, file);
    for (const [scope, rules] of this.transient)
      this.transient.set(
        scope,
        rules.filter((r) => !affected(r)),
      );
    const db = this.database();
    for (const row of db
      .prepare("SELECT id,path FROM locations WHERE subject=? AND scope<>''")
      .all(subject))
      if (inside(file, String(row.path)) || inside(String(row.path), file))
        db.prepare('DELETE FROM locations WHERE id=?').run(row.id);
  }
  delegate(taskId: string, turn?: AbortSignal) {
    if (!turn || turn.aborted) return;
    const id = this.turnId(turn);
    this.delegated.set(taskId, id);
    const inherited = this.transient.get(id);
    if (inherited) this.transient.set(taskId, [...inherited]);
  }
  endTask(taskId: string) {
    this.delegated.delete(taskId);
    this.transient.delete(taskId);
    const owner = this.owner();
    if (owner)
      this.database()
        .prepare('DELETE FROM locations WHERE subject=? AND scope=?')
        .run(owner.subject, 'task:' + taskId);
  }
  clear() {
    this.revision++;
    this.waiting.clear();
    this.delegated.clear();
    this.transient.clear();
    this.turns = new WeakMap();
  }
  taskWaitSince(taskId: string) {
    const subject = this.owner()?.subject;
    for (const wait of this.waiting)
      if (wait.subject === subject && wait.taskId === taskId && !wait.signal.aborted)
        return wait.since;
  }
  close() {
    this.clear();
    this.db?.close();
    this.db = undefined;
  }
  private turnId(turn: AbortSignal) {
    let key = this.turns.get(turn);
    if (!key) {
      key = randomUUID();
      this.turns.set(turn, key);
      turn.addEventListener('abort', () => this.transient.delete(key!), { once: true });
    }
    return key;
  }
  async committed(args: string) {
    const { path: file, previous } = JSON.parse(args);
    if (typeof file !== 'string' || !path.isAbsolute(file) || typeof previous !== 'string')
      throw new Error(t('invalidToolApprovalRequest'));
    const { subject } = this.current();
    const target = await locate(file);
    if (target.exists && subject === this.current().subject && !path.relative(file, target.path)) {
      this.database()
        .prepare('UPDATE locations SET identity=? WHERE subject=? AND path=? AND identity=?')
        .run(target.identity, subject, file, previous);
      for (const rules of this.transient.values())
        for (const rule of rules)
          if (rule.path === file && rule.identity === previous) rule.identity = target.identity;
    }
    return 'updated';
  }
  async authorize(
    value: {
      path: string;
      level: LocationLevel;
      create?: boolean;
      directory?: boolean;
      workdir?: string;
      copyTo?: string;
    },
    prompt: ApprovalPrompt,
    strict: boolean,
  ) {
    if (
      typeof value.path !== 'string' ||
      !path.isAbsolute(value.path) ||
      !['read', 'write', 'execute'].includes(value.level) ||
      (value.copyTo !== undefined &&
        (value.level !== 'read' ||
          typeof value.copyTo !== 'string' ||
          !path.isAbsolute(value.copyTo)))
    )
      throw new Error(t('invalidToolApprovalRequest'));
    const owner = this.current();
    const version = this.revision;
    const { signal, taskId } = prompt;
    const { turn, task } = await this.context(prompt);
    const request = turn ? this.turnId(turn) : taskId;
    const parent = taskId ? this.delegated.get(taskId) : undefined;
    const verify = () => {
      signal.throwIfAborted();
      turn?.throwIfAborted();
      const now = this.current();
      if (
        now.subject !== owner.subject ||
        now.workspace !== owner.workspace ||
        version !== this.revision
      )
        throw new Error(t('accessChanged'));
      if (value.level === 'execute' && !now.allowExec) throw new Error(t('executionDisabled'));
      return now.full;
    };
    const workspace = await realpath(owner.workspace);
    const check = async (queued: boolean): Promise<string | undefined> => {
      if (verify()) return 'allow-once';
      let target = await locate(value.path, value.directory);
      let allowed = 'allow-once';
      const level = value.level;
      const write = level !== 'read';
      const scope = task ? 'task:' + task : '';
      const rules = [
        ...this.rules(owner.subject),
        ...(scope ? this.rules(owner.subject, scope) : []),
        ...(request ? (this.transient.get(request) ?? []) : []),
        ...(parent ? (this.transient.get(parent) ?? []) : []),
      ];
      if (level === 'execute') {
        const profile = await realpath(this.directory);
        const blocked = (root: string) =>
          inside(root, profile) ||
          (inside(profile, root) && !inside(workspace, root)) ||
          rules.some((r) => r.restricted && inside(root, r.path) && path.relative(root, r.path));
        // A task can mount a project instead of the global workspace.
        if (
          blocked(target.path) &&
          typeof value.workdir === 'string' &&
          path.isAbsolute(value.workdir)
        ) {
          const directory = await locate(value.workdir);
          if (
            !inside(target.path, directory.path) ||
            inside(profile, directory.path) ||
            rules.some((r) => r.restricted && inside(r.path, directory.path))
          )
            throw new Error(t('accessRestricted'));
          target = directory;
          allowed = 'allow-workdir';
        }
        if (!target.folder || !target.exists || blocked(target.path))
          throw new Error(t('accessRestricted'));
      }
      const coverage = async (file: string, required: LocationLevel) => {
        const modifies = required !== 'read';
        const matches: Rule[] = [];
        for (const rule of rules) {
          if (path.relative(rule.path, file) && !(rule.folder && inside(rule.path, file))) continue;
          if (!rule.restricted && (await locate(rule.path, rule.folder)).identity !== rule.identity)
            continue;
          if (strict && rule.scope && rule.scope !== request && modifies && task === taskId)
            continue;
          matches.push(rule);
        }
        const restricted = matches.some((r) => r.restricted);
        const defaults = inside(workspace, file) && (!modifies || (!strict && !restricted));
        const compatible = matches.some(
          (rule) =>
            (!modifies || required === rule.level || rule.level === 'execute') &&
            (!modifies || matches.every((r) => !r.restricted || r.path.length <= rule.path.length)),
        );
        return { covered: defaults || compatible, restricted, matches };
      };
      const { covered, restricted, matches } = await coverage(target.path, level);
      const activeSignal = turn ? AbortSignal.any([signal, turn]) : signal;
      if (value.copyTo !== undefined) {
        const destination = await locate(value.copyTo);
        const writable = await coverage(destination.path, 'write');
        if (verify() || (covered && writable.covered)) return 'allow-once';
        if (!queued) return;
        // Missing either right: confirm this copy once, without granting either location.
        if (!(await this.confirm({ ...prompt, signal: activeSignal }))) return 'deny';
        verify();
        return 'allow-once';
      }
      const receipt = (item: typeof target) =>
        'allow-once:' + JSON.stringify({ path: item.path, previous: item.identity });
      if (verify()) return 'allow-once';
      if (covered) {
        if (level === 'write' && !target.folder && matches.some((r) => !r.folder))
          return receipt(target);
        return allowed;
      }
      if (!queued) return;
      const grant =
        value.create && !target.exists && !restricted
          ? await locate(path.dirname(target.path), true)
          : target;
      if (verify()) return 'allow-once';
      let duration: AccessDuration = 'request';
      const accepted = await this.confirm({
        ...prompt,
        signal: activeSignal,
        message: t(
          level === 'read' ? 'accessRead' : level === 'write' ? 'accessWrite' : 'accessRun',
          { target: grant.path },
        ),
        location: {
          path: grant.path,
          folder: grant.folder,
          level,
          temporaryScope: task ? undefined : turn ? 'turn' : 'once',
        },
        workspace: level === 'execute' ? grant.path : prompt.workspace,
        duration: (choice) => {
          duration = choice;
        },
      });
      if (!accepted) return 'deny';
      if (verify()) return 'allow-once';
      if ((await locate(grant.path, grant.folder)).identity !== grant.identity)
        throw new Error(t('accessChanged'));
      if (verify()) return 'allow-once';
      const choice = duration as AccessDuration;
      const persistent = choice === 'always' || (choice === 'task' && !!scope);
      const rule: Rule = {
        ...grant,
        level,
        restricted: 0,
        id: randomUUID(),
        scope: choice === 'always' ? '' : scope,
      };
      if (persistent) this.save(owner.subject, rule);
      if (request && (!persistent || strict))
        this.transient.set(request, [
          ...(this.transient.get(request) ?? []),
          { ...rule, scope: request },
        ]);
      return write && (!grant.exists || !grant.folder) ? receipt(grant) : allowed;
    };
    const ready = await check(false);
    if (ready) return ready;
    // Serialize only missing decisions and look again after the earlier answer.
    const wait = taskId ? { subject: owner.subject, taskId, since: Date.now(), signal } : undefined;
    if (wait) this.waiting.add(wait);
    const pending = this.queue.then(() => check(true));
    this.queue = pending.then(
      () => {},
      () => {},
    );
    try {
      return (await pending) ?? 'deny';
    } finally {
      if (wait) this.waiting.delete(wait);
    }
  }
}
