import { AgentError } from '../agent-bridge/protocol';
import { t } from '../locales/work';
import { isUtf8 } from 'node:buffer';
import { createHash, randomUUID } from 'node:crypto';
import { link, lstat, mkdir, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { createTwoFilesPatch, OMIT_HEADERS } from 'diff';
import { marked, type Token } from 'marked';
import { localFileReference } from '../../shared/files/local';
import type { WorkDeliveryFile, WorkFileDiff } from '../../shared/work/domain';
import { directoryProject } from '../agent-bridge/project-identity';

export async function archiveWorkDeliveries(
  directory: string,
  projectDirectory: string,
  summary: string,
) {
  const links = new Set<string>();
  const plainPath = summary.trim();
  const paths = new Set(path.isAbsolute(plainPath) ? [plainPath] : []);
  const declared = new Set<string>();
  const extension = /\.(?:html?|md|txt|pdf|pptx?|docx?|xlsx?|csv|json|png|svg|zip|css|js)$/i;
  // Pi can hand back workspace-relative paths on their own lines without Markdown.
  const recordLines = (text: string, target: Set<string>) => {
    for (const line of text.split('\n')) {
      const value = line.trim();
      if (extension.test(value)) target.add(value);
    }
  };
  const recordDeclared = (entry: Token) => {
    if (entry.type === 'codespan') declared.add(entry.text);
    if (entry.type === 'link') declared.add(entry.href);
    if (entry.type === 'text' && entry.tokens) recordLines(entry.text, declared);
  };
  const label = /^(新增文件|交付文件|交付物|Deliverables?)\s*[:：]?$/i;
  const prefix = /^(?:(?:新增文件|交付文件|交付物|Deliverables?)\s*[:：]|已新建\s)/i;
  const blocks = marked.lexer(summary).filter((token) => token.type !== 'space');
  for (const [index, block] of blocks.entries()) {
    const previous = blocks[index - 1];
    if (
      block.type === 'list' &&
      (previous?.type === 'paragraph' || previous?.type === 'heading') &&
      label.test(previous.text.replace(/\*\*/g, '').trim())
    )
      marked.walkTokens([block], recordDeclared);
  }
  marked.walkTokens(blocks, (token) => {
    if (token.type === 'paragraph' || (token.type === 'text' && token.tokens)) {
      const text = token.text.trim();
      if (prefix.test(text)) {
        recordLines(text.replace(prefix, ''), declared);
        marked.walkTokens(token.tokens!, recordDeclared);
      } else recordLines(text, paths);
    }
    if (token.type === 'table') {
      for (const [key, value] of token.rows) {
        if (value && label.test(key.text.trim())) {
          recordLines(value.text, declared);
          marked.walkTokens(value.tokens, recordDeclared);
        }
      }
    }
    if (token.type === 'link') links.add(token.href);
    else if (token.type === 'codespan' && extension.test(token.text)) paths.add(token.text);
  });
  const save = async (references: Set<string>) =>
    (
      await Promise.all(
        [...references]
          .slice(0, 20)
          .map((value) =>
            archiveWorkDelivery(directory, projectDirectory, value).catch(() => undefined),
          ),
      )
    ).filter((file) => file !== undefined);
  // Only infer filenames when the reply has no declared deliverables or usable links.
  const explicit = await save(new Set([...declared, ...links]));
  const files = explicit.length || declared.size ? explicit : await save(paths);
  return [...new Map(files.map((file) => [file.source, file])).values()];
}

export async function archiveWorkDelivery(
  directory: string,
  projectDirectory: string,
  value: string,
): Promise<WorkDeliveryFile | undefined> {
  const reference = localFileReference(value, true);
  if (!reference) return;
  const source = await realpath(path.resolve(projectDirectory, reference)).catch(() => '');
  if (!source || !directoryProject([{ directory: projectDirectory }], source)) return;
  const info = await stat(source);
  if (!info.isFile() || info.size > 32 * 1024 * 1024) return;
  const content = await readFile(source);
  const sha256 = createHash('sha256').update(content).digest('hex');
  const name = path.basename(source);
  const folder = path.join(directory, sha256);
  const archived = path.join(folder, name);
  await mkdir(folder, { recursive: true });
  const temporary = path.join(folder, `.${randomUUID()}.tmp`);
  try {
    await writeFile(temporary, content, { mode: 0o600 });
    // Publish the finished private copy without replacing an existing archive.
    // Concurrent tasks may legitimately produce the same bytes and name.
    try {
      await link(temporary, archived);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error;
      const existing = await lstat(archived);
      if (
        !existing.isFile() ||
        existing.size !== content.length ||
        !(await readFile(archived)).equals(content)
      )
        throw error;
    }
  } finally {
    await rm(temporary, { force: true });
  }
  return { source, path: archived, name, sha256, bytes: content.length };
}

export async function verifiedDelivery(file: WorkDeliveryFile) {
  const info = await lstat(file.path).catch(() => undefined);
  if (!info?.isFile() || info.size !== file.bytes) throw new AgentError(t('deliveryChanged'), 409);
  const bytes = await readFile(file.path).catch(() => undefined);
  if (
    !bytes ||
    bytes.length !== file.bytes ||
    createHash('sha256').update(bytes).digest('hex') !== file.sha256
  )
    throw new AgentError(t('deliveryChanged'), 409);
  return bytes;
}

export async function compareWorkFiles(
  before: WorkDeliveryFile | undefined,
  after: WorkDeliveryFile,
): Promise<WorkFileDiff> {
  if (Math.max(before?.bytes || 0, after.bytes) > 512 * 1024) return { message: t('fileTooLarge') };
  const [oldBytes, newBytes] = await Promise.all([
    before ? verifiedDelivery(before) : Buffer.alloc(0),
    verifiedDelivery(after),
  ]);
  if (before?.sha256 === after.sha256) return { message: t('bothVersionsAreIdentical') };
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
