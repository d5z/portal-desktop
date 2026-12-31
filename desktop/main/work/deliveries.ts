import { t } from '../locales/work';
import { isUtf8 } from 'node:buffer';
import { createHash, randomUUID } from 'node:crypto';
import {
  link,
  lstat,
  mkdir,
  open,
  opendir,
  readFile,
  realpath,
  rm,
  stat,
  writeFile,
} from 'node:fs/promises';
import path from 'node:path';
import { createTwoFilesPatch, OMIT_HEADERS } from 'diff';
import { deliveryManifest } from './delivery-manifest';
import { deliveryFileReference } from '../../shared/files/local';
import { isRecentWorkArtifact } from '../../shared/work/view';
import { listSeparator } from '../../shared/i18n';
import { AgentError } from '../agent-bridge/protocol';
import {
  workDirectoryKey,
  type WorkPlanVersion,
  type WorkExecutionVersion,
  type WorkDeliveryFile,
  type WorkFileDiff,
  type WorkItem,
  type WorkResult,
} from '../../shared/work/domain';
import { directoryProject } from '../agent-bridge/project-identity';

export const workDeliveryFileLimit = 20;

/** A timeout has no final manifest. Only the folder allocated for this turn is evidence. */
export async function archiveTimeoutFiles(
  projectDirectory: string,
  output: string | undefined,
  archive: DeliveryArchive,
) {
  const files: WorkDeliveryFile[] = [];
  if (!output) return { files, notice: t('timeoutFilesUnchecked') };
  const store = path.join(projectDirectory, 'deliveries');
  let unchecked = false;
  try {
    if (workDirectoryKey(await realpath(output)) !== workDirectoryKey(output))
      throw new AgentError(t('defaultDirectoryMoved'), 403);
    for await (const entry of await opendir(output, { recursive: true })) {
      if (!entry.isFile() || !isRecentWorkArtifact(entry.name) || /^(?:\.|~\$)/.test(entry.name))
        continue;
      if (files.length === workDeliveryFileLimit) {
        unchecked = true;
        break;
      }
      const source = path.join(entry.parentPath, entry.name);
      try {
        const file = await archiveWorkDelivery(store, output, source, output, archive);
        if (file.bytes) files.push(file);
      } catch {
        unchecked = true;
      }
    }
  } catch {
    unchecked = true;
  }
  const notice = [
    files.length &&
      t('timeoutDrafts', { files: files.map((file) => file.name).join(listSeparator) }),
    unchecked ? t('timeoutFilesUnchecked') : !files.length && t('noTimeoutFiles'),
  ]
    .filter(Boolean)
    .join('\n');
  return { files, notice };
}

type DeliveryPlan = Pick<
  WorkPlanVersion,
  'title' | 'description' | 'specification' | 'goal' | 'acceptanceCriteria'
>;

// Only enforce explicit output requirements. Input examples may also name files.
function requiredOutputs(plan?: DeliveryPlan) {
  const outputs = new Set<string>();
  if (!plan) return outputs;
  const fields = [
    plan.title,
    plan.description,
    plan.specification,
    plan.goal,
    ...(plan.acceptanceCriteria ?? []),
  ];
  const requirement =
    /(?:(?:必须|务必|须)(?:交付?|提交|给出?|提供|输出)|\bmust (?:deliver|submit|provide|produce)\b)\s*[:：]?/i;
  for (const field of fields) {
    for (const segment of field?.split(requirement).slice(1) ?? []) {
      const [clause] = segment.split(/[。；;!！?？\n]/, 1);
      let found = false;
      for (const [word, quoted] of clause.matchAll(/[`"“]([^`"”]+)[`"”]|[^\s、，,`"'“”]+/g)) {
        if (/^(?:using|from|based|参考|使用|基于)$/i.test(word)) break;
        if (/^(?:和|及|与|and)$/i.test(word)) continue;
        const file = deliveryFileReference(quoted ?? word.replace(/\.$/, ''));
        if (file) {
          outputs.add(file);
          found = true;
        } else if (found) break;
      }
    }
  }
  return outputs;
}

/** Both collection and an explicit retry use the original turn's report, roots and plan. */
export async function archiveWorkResult(
  projectDirectory: string,
  result: WorkResult,
  item?: WorkItem,
  archive?: DeliveryArchive,
) {
  const version = result.planVersion ?? item?.runPlans?.[result.taskId];
  const plan = item?.planHistory?.find((row) => row.version === version) ?? item;
  try {
    const files = await archiveWorkDeliveries(
      path.join(projectDirectory, 'deliveries'),
      result.workdir,
      result.summary,
      plan,
      result.deliveryDirectory,
      archive,
    );
    return { files: files.length ? files : undefined };
  } catch (error) {
    if (!(error instanceof AgentError)) throw error;
    return { deliveryError: error.message };
  }
}

/** Only the result bound to this execution can override its legacy file index. */
export function executionFiles(results: WorkResult[], run: WorkExecutionVersion) {
  return results.find((result) => result.id === run.resultId)?.files ?? run.files;
}

const maxBytes = 32 * 1024 * 1024;
type DeliverySource = { source: string; dev: number; ino: number };

// Copy outside the ledger lock. Only files attached to the committed result may
// enter the shared content store, even when a retry or supplement loses a race.
export class DeliveryArchive {
  private staged = new Map<WorkDeliveryFile, string>();

  async stage(directory: string, { source, dev, ino }: DeliverySource) {
    // Other files may have been checked since realpath. Read the checked regular file only.
    await using handle = await open(source, 'r');
    const info = await handle.stat();
    if (info.dev !== dev || info.ino !== ino || !info.isFile())
      throw new AgentError(t('artifactSourceChanged'), 409);
    if (info.size > maxBytes) throw new AgentError(t('deliveryTooLarge', { file: source }), 400);
    const content = await handle.readFile();
    if (content.length > maxBytes)
      throw new AgentError(t('deliveryTooLarge', { file: source }), 400);
    const sha256 = createHash('sha256').update(content).digest('hex');
    const name = path.basename(source);
    const folder = path.join(directory, sha256);
    const file = { source, path: path.join(folder, name), name, sha256, bytes: content.length };
    const existing = await lstat(file.path).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') throw error;
    });
    if (existing) {
      if (
        !existing.isFile() ||
        existing.size !== file.bytes ||
        !content.equals(await readFile(file.path))
      )
        throw new AgentError(t('deliveryArchiveFailed', { file: source }), 400);
      return file;
    }
    await mkdir(folder, { recursive: true });
    const temporary = path.join(folder, `.${randomUUID()}.tmp`);
    this.staged.set(file, temporary);
    await writeFile(temporary, content, { mode: 0o600, flag: 'wx' });
    return file;
  }

  async commit(results: Pick<WorkResult, 'files'>[], persist?: () => Promise<void>) {
    const created: string[] = [];
    try {
      if (this.staged.size) {
        for (const result of results) {
          for (const file of result.files ?? []) {
            const temporary = this.staged.get(file);
            if (!temporary) continue;
            // Atomic create, never replace or roll back an existing shared snapshot.
            try {
              await link(temporary, file.path);
              created.push(file.path);
            } catch (error) {
              if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
            }
          }
        }
      }
      await persist?.();
    } catch (error) {
      await Promise.all(created.map((file) => rm(file, { force: true })));
      throw error;
    }
  }

  async [Symbol.asyncDispose]() {
    await Promise.all([...this.staged.values()].map((file) => rm(file, { force: true })));
  }
}

function archiveError(error: unknown, file: string) {
  if (error instanceof AgentError) return error;
  const code = (error as NodeJS.ErrnoException).code;
  if (code === 'ENOENT' || code === 'ENOTDIR')
    return new AgentError(t('deliveryFileMissing', { file }), 400);
  if (code === 'EACCES' || code === 'EPERM')
    return new AgentError(t('deliveryFileDenied', { file }), 400);
  return new AgentError(t('deliveryArchiveFailed', { file }), 400);
}

export async function archiveWorkDeliveries(
  directory: string,
  projectDirectory: string | undefined,
  summary: string,
  plan?: DeliveryPlan,
  deliveryDirectory?: string,
  transaction?: DeliveryArchive,
) {
  const { references, inferred, invalid } = deliveryManifest(summary);
  if (invalid) throw new AgentError(t('deliveryInvalidPath', { file: invalid }), 400);
  const required = requiredOutputs(plan);
  if (!projectDirectory) {
    if ((!inferred && references.length) || required.size)
      throw new AgentError(t('artifactFolderRequired'), 400);
    return [];
  }
  const errors: string[] = [];
  const limit = workDeliveryFileLimit;
  if (references.length > limit && !inferred)
    errors.push(t('deliveryFileLimit', { limit, files: references.slice(limit).join(', ') }));
  const sources = new Map<string, DeliverySource>();
  // Relative links retain their working-folder meaning. A relative requirement can
  // also be satisfied by an explicit output link with the same full relative name.
  const missing = new Set(required);
  const requiredPaths = new Map<string, string[]>();
  for (const name of required) {
    for (const base of [projectDirectory, deliveryDirectory]) {
      if (!base) continue;
      const key = workDirectoryKey(path.resolve(base, name));
      requiredPaths.set(key, [...(requiredPaths.get(key) ?? []), name]);
    }
  }
  const match = (source: string) => {
    const names = requiredPaths.get(workDirectoryKey(source));
    for (const name of names ?? []) missing.delete(name);
    return !!names;
  };
  // Keep missing-file diagnostics even for an over-limit declaration. No bytes
  // are copied until both the list and every mandatory source have passed.
  for (const value of references.slice(0, limit)) {
    try {
      const checked = await deliverySource(directory, projectDirectory, value, deliveryDirectory);
      sources.set(workDirectoryKey(checked.source), checked);
      match(checked.source);
    } catch (error) {
      const mandatory = match(path.resolve(projectDirectory, value));
      if (!inferred || mandatory) errors.push(archiveError(error, value).message);
    }
  }
  for (const file of missing) errors.push(t('requiredFileMissing', { file }));
  if (errors.length) throw new AgentError(errors.join('\n'), 400);

  return snapshotFiles(directory, sources.values(), transaction);
}

async function snapshotFiles(
  directory: string,
  sources: Iterable<DeliverySource>,
  transaction?: DeliveryArchive,
) {
  const archive = transaction ?? new DeliveryArchive();
  await using local = transaction ? undefined : archive;
  const files: WorkDeliveryFile[] = [];
  for (const checked of sources) {
    try {
      files.push(await archive.stage(directory, checked));
    } catch (error) {
      throw archiveError(error, checked.source);
    }
  }
  await local?.commit([{ files }]);
  return files;
}

/** Check resolved files against the roots captured at dispatch, never a caller-supplied folder. */
export function inDeliveryScope(
  source: string,
  workdir: string,
  deliveryDirectory: string | undefined,
  store: string,
) {
  // A registered project can contain the entire profile (e.g. a home directory).
  // That must not make another task's or Being's output folder an eligible source.
  if (deliveryDirectory && directoryProject([{ directory: deliveryDirectory }], source))
    return true;
  return (
    !!directoryProject([{ directory: workdir }], source) &&
    !directoryProject([{ directory: path.join(store, 'outputs') }], source)
  );
}

async function deliverySource(
  directory: string,
  projectDirectory: string,
  value: string,
  deliveryDirectory?: string,
) {
  const file = { file: value };
  const source = await realpath(path.resolve(projectDirectory, value));
  if (!inDeliveryScope(source, projectDirectory, deliveryDirectory, path.dirname(directory)))
    throw new AgentError(
      t(deliveryDirectory ? 'outsideDeliveryScope' : 'deliveryOutsideFolder', file),
      400,
    );
  const info = await stat(source);
  if (!info.isFile()) throw new AgentError(t('deliveryNotFile', file), 400);
  if (deliveryFileReference(source) !== source)
    throw new AgentError(t('deliveryInvalidPath', file), 400);
  if (info.size > maxBytes) throw new AgentError(t('deliveryTooLarge', file), 400);
  return { source, dev: info.dev, ino: info.ino };
}

export async function archiveWorkDelivery(
  directory: string,
  projectDirectory: string,
  value: string,
  deliveryDirectory?: string,
  transaction?: DeliveryArchive,
): Promise<WorkDeliveryFile> {
  try {
    const reference = deliveryFileReference(value);
    if (!reference) throw new AgentError(t('invalidArtifact'), 400);
    const source = await deliverySource(directory, projectDirectory, reference, deliveryDirectory);
    const [file] = await snapshotFiles(directory, [source], transaction);
    return file;
  } catch (error) {
    throw archiveError(error, value);
  }
}

export async function compareWorkFiles(
  before: WorkDeliveryFile | undefined,
  after: WorkDeliveryFile,
): Promise<WorkFileDiff> {
  if (before?.sha256 === after.sha256) return { message: t('bothVersionsAreIdentical') };
  if (Math.max(before?.bytes || 0, after.bytes) > 512 * 1024) return { message: t('fileTooLarge') };
  const [oldBytes, newBytes] = await Promise.all([
    before ? readFile(before.path) : Buffer.alloc(0),
    readFile(after.path),
  ]);
  if ([oldBytes, newBytes].some((bytes) => bytes.includes(0) || !isUtf8(bytes)))
    return { message: t('nonTextDiff') };
  const patch = createTwoFilesPatch(
    after.name,
    after.name,
    oldBytes.toString(),
    newBytes.toString(),
    undefined,
    undefined,
    { context: 3, timeout: 100, headerOptions: OMIT_HEADERS },
  );
  if (patch === undefined) return { message: t('diffTooLarge') };
  const lines = patch.split('\n').filter(Boolean);
  return {
    lines,
    added: lines.filter((line) => line.startsWith('+')).length,
    removed: lines.filter((line) => line.startsWith('-')).length,
  };
}
