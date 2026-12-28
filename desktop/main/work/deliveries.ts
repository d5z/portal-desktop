import { t } from '../locales/work';
import { isUtf8 } from 'node:buffer';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, realpath, rename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { createTwoFilesPatch, OMIT_HEADERS } from 'diff';
import { marked, type Token } from 'marked';
import { localFileReference } from '../../shared/files/local';
import { AgentError } from '../agent-bridge/protocol';
import {
  workDirectoryKey,
  type WorkPlanVersion,
  type WorkDeliveryFile,
  type WorkFileDiff,
  type WorkItem,
  type WorkResult,
} from '../../shared/work/domain';
import { directoryProject } from '../agent-bridge/project-identity';

export const workDeliveryFileLimit = 20;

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
        const file = localFileReference(quoted ?? word.replace(/\.$/, ''));
        if (file) {
          outputs.add(file);
          found = true;
        } else if (found) break;
      }
    }
  }
  return outputs;
}

function deliveryReferences(summary: string) {
  const links = new Set<string>();
  const paths = new Set<string>();
  const declared = new Set<string>();
  const standalone = new Set<string>();
  let hasDeclaration = false;
  const extension =
    /\.(?:html?|md|markdown|txt|pdf|pptx?|docx?|xlsx?|csv|json|png|jpe?g|gif|webp|svg|zip|css|[jt]sx?|py|rs|ya?ml|log|sh|sql)$/i;
  // Pi can hand back workspace-relative paths on their own lines without Markdown.
  const recordLines = (text: string, target: Set<string>) => {
    for (const line of text.split('\n')) {
      const entries = target === declared ? line.split(/[，、,；;]|\s+(?:和|及|and)\s+/i) : [line];
      for (const entry of entries) {
        const value = entry.trim();
        if (target !== declared && !extension.test(value) && !path.isAbsolute(value)) continue;
        const file = localFileReference(value);
        if (file) target.add(file);
      }
    }
  };
  const recordLink = (href: string, target: Set<string>) => {
    const file = localFileReference(href, true);
    if (file) target.add(file);
    else if (target === declared && !/^(?:[a-z][a-z0-9+.-]+:\/\/|#)/i.test(href))
      throw new AgentError(t('deliveryInvalidPath', { file: href }), 400);
  };
  const recordDeclared = (entry: Token) => {
    if (entry.type === 'codespan' && localFileReference(entry.text)) declared.add(entry.text);
    if (entry.type === 'link') recordLink(entry.href, declared);
    if (entry.type === 'text' && entry.tokens) recordLines(entry.text, declared);
  };
  const label = /^(新增文件|交付文件|交付物|本轮交付|Deliverables?)\s*[:：]?$/i;
  const prefix = /^(?:(?:新增文件|交付文件|交付物|本轮交付|Deliverables?)\s*[:：]|已新建\s)/i;
  const blocks = marked.lexer(summary).filter((token) => token.type !== 'space');
  const labelledParagraphs = new Set<Token>();
  for (const [index, block] of blocks.entries()) {
    const previous = blocks[index - 1];
    if (
      (previous?.type === 'paragraph' || previous?.type === 'heading') &&
      label.test(previous.text.replace(/\*\*/g, '').trim())
    ) {
      if (block.type === 'paragraph') labelledParagraphs.add(block);
      if (block.type === 'list') {
        hasDeclaration = true;
        marked.walkTokens([block], recordDeclared);
      }
    }
  }
  marked.walkTokens(blocks, (token) => {
    if (token.type === 'paragraph' || (token.type === 'text' && token.tokens)) {
      const text = token.text.replace(/\*\*/g, '').trim();
      // A paragraph can continue with links or code from an unrelated task.
      let collecting = labelledParagraphs.has(token) || prefix.test(text);
      if (collecting) hasDeclaration = true;
      else recordLines(text, standalone);
      for (const entry of token.tokens!) {
        if (entry.type !== 'text') {
          if (collecting) marked.walkTokens([entry], recordDeclared);
          continue;
        }
        const parts = entry.text.split(/(\.\s|[。，,；;\n])/);
        for (let index = 0; index < parts.length; index += 2) {
          const value = parts[index].trim();
          // A separator can continue the file list, but a new field starts its own scope.
          if ((index && /^[。.]/.test(parts[index - 1])) || /^[^:：]{2,16}[:：]/.test(value))
            collecting = false;
          if (prefix.test(value) || (declared.size && /^另附/.test(value))) {
            collecting = true;
            hasDeclaration = true;
          }
          if (collecting) recordLines(value.replace(prefix, ''), declared);
        }
      }
    }
    if (token.type === 'table') {
      for (const [key, value] of token.rows) {
        if (value && label.test(key.text.trim())) {
          hasDeclaration = true;
          recordLines(value.text, declared);
          marked.walkTokens(value.tokens, recordDeclared);
        }
      }
    }
    if (token.type === 'link') recordLink(token.href, links);
    else if (token.type === 'codespan' && extension.test(token.text)) paths.add(token.text);
  });
  if (hasDeclaration) return { references: [...declared], inferred: false };
  const explicit = new Set([...links, ...standalone]);
  return { references: [...(explicit.size ? explicit : paths)], inferred: !explicit.size };
}

/** Dispatch snapshots separately so the accompanying text cannot point back to live outputs. */
export function deliveryNotes(summary: string, files: WorkDeliveryFile[]) {
  let notes = summary;
  marked.walkTokens(marked.lexer(summary), (token) => {
    if ((token.type === 'link' || token.type === 'image') && localFileReference(token.href, true))
      notes = notes.replaceAll(token.raw, '');
  });
  for (const file of files) notes = notes.replaceAll(file.source, () => file.name);
  return notes.trim();
}

/** Both collection and an explicit retry use the original turn's report, roots and plan. */
export async function archiveWorkResult(
  projectDirectory: string,
  result: WorkResult,
  item?: WorkItem,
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
    );
    return { files: files.length ? files : undefined };
  } catch (error) {
    if (!(error instanceof AgentError)) throw error;
    return { deliveryError: error.message };
  }
}

export async function archiveWorkDeliveries(
  directory: string,
  projectDirectory: string | undefined,
  summary: string,
  plan?: DeliveryPlan,
  deliveryDirectory?: string,
) {
  // Choose the manifest before doing I/O. A failed link must never change which files we select.
  const { references, inferred } = deliveryReferences(summary);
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
  const files = new Map<string, WorkDeliveryFile>();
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
  for (const value of references.slice(0, limit)) {
    try {
      const file = await archiveWorkDelivery(directory, projectDirectory, value, deliveryDirectory);
      files.set(workDirectoryKey(file.source), file);
      match(file.source);
    } catch (error) {
      if (!(error instanceof AgentError)) throw error;
      const mandatory = match(path.resolve(projectDirectory, value));
      if (!inferred || mandatory) errors.push(error.message);
    }
  }
  for (const file of missing.values()) errors.push(t('requiredFileMissing', { file }));
  if (errors.length) throw new AgentError(errors.join('\n'), 400);
  return [...files.values()];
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

export async function archiveWorkDelivery(
  directory: string,
  projectDirectory: string,
  value: string,
  deliveryDirectory?: string,
): Promise<WorkDeliveryFile> {
  const reference = localFileReference(value);
  if (!reference) throw new AgentError(t('invalidArtifact'), 400);
  const file = { file: value };
  try {
    const source = await realpath(path.resolve(projectDirectory, reference));
    if (!inDeliveryScope(source, projectDirectory, deliveryDirectory, path.dirname(directory)))
      throw new AgentError(
        t(deliveryDirectory ? 'outsideDeliveryScope' : 'deliveryOutsideFolder', file),
        400,
      );
    const info = await stat(source);
    if (!info.isFile()) throw new AgentError(t('deliveryNotFile', file), 400);
    if (info.size > 32 * 1024 * 1024) throw new AgentError(t('deliveryTooLarge', file), 400);
    const content = await readFile(source);
    const sha256 = createHash('sha256').update(content).digest('hex');
    const name = path.basename(source);
    const folder = path.join(directory, sha256);
    const archived = path.join(folder, name);
    await mkdir(folder, { recursive: true });
    const temporary = path.join(folder, `.${randomUUID()}.tmp`);
    try {
      await writeFile(temporary, content, { mode: 0o600 });
      await rename(temporary, archived);
    } finally {
      await rm(temporary, { force: true });
    }
    return { source, path: archived, name, sha256, bytes: content.length };
  } catch (error) {
    if (error instanceof AgentError) throw error;
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' || code === 'ENOTDIR')
      throw new AgentError(t('deliveryFileMissing', file), 400);
    if (code === 'EACCES' || code === 'EPERM')
      throw new AgentError(t('deliveryFileDenied', file), 400);
    throw new AgentError(t('deliveryArchiveFailed', file), 400);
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
