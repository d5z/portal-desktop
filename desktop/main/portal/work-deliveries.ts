import { isUtf8 } from 'node:buffer';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, realpath, rename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { createTwoFilesPatch, OMIT_HEADERS } from 'diff';
import { marked } from 'marked';
import { localFileReference } from '../../shared/local-file';
import type { WorkDeliveryFile, WorkFileDiff } from '../../shared/work';
import { directoryProject } from './work-projects';

export async function archiveWorkDeliveries(directory: string, projectDirectory: string, summary: string) {
  const links = new Set<string>();
  const paths = new Set<string>();
  const declared = new Set<string>();
  marked.walkTokens(marked.lexer(summary), token => {
    if (token.type === 'paragraph' && /^(?:(?:新增文件|交付文件|交付物|Deliverables?)\s*[:：]|已新建\s)/i.test(token.text.trim())) {
      marked.walkTokens(token.tokens!, entry => {
        if (entry.type === 'codespan') declared.add(entry.text);
        if (entry.type === 'link') declared.add(entry.href);
      });
    }
    if (token.type === 'table') {
      for (const [label, value] of token.rows) {
        if (!value || !/^(新增文件|交付文件|交付物|Deliverables?)$/i.test(label.text.trim())) continue;
        marked.walkTokens(value.tokens, entry => {
          if (entry.type === 'codespan') declared.add(entry.text);
          if (entry.type === 'link') declared.add(entry.href);
        });
      }
    }
    if (token.type === 'link') links.add(token.href);
    else if (token.type === 'codespan' && /\.(?:html?|md|txt|pdf|pptx?|docx?|xlsx?|csv|json|png|svg|zip|css|js)$/i.test(token.text))
      paths.add(token.text);
  });
  const save = async (references: Set<string>) => (await Promise.all([...references].slice(0, 20).map(value =>
    archiveWorkDelivery(directory, projectDirectory, value).catch(() => undefined)))).filter(file => file !== undefined);
  // Only infer filenames when the reply has no declared deliverables or usable links.
  const explicit = await save(new Set([...declared, ...links]));
  const files = explicit.length || declared.size ? explicit : await save(paths);
  return [...new Map(files.map(file => [file.source, file])).values()];
}

/** Collect a native run against its tool receipt. Keep the report and its relative assets together. */
export async function collectPublishedDelivery(directory: string, workspace: string, taskId: string, receipt: string) {
  const digest = /^manifest_sha256: ([a-f0-9]{64})$/m.exec(receipt)?.[1];
  if (!digest || !/^sub_[\w-]+$/.test(taskId)) throw new Error('归档回执无效');
  const root = await realpath(workspace);
  const folder = await realpath(path.join(root, 'work-deliveries', taskId));
  if (path.relative(path.join(root, 'work-deliveries', taskId), folder)) throw new Error('归档目录已改变');
  const store = path.join(directory, 'runs', digest);
  const files: WorkDeliveryFile[] = [];
  const collect = async (file: string, expected: string) => {
    const source = path.join(folder, file);
    if (file.split(/[\\/]/).some(part => !part || part === '.' || part === '..' || part.includes(':')) ||
        path.relative(source, await realpath(source))) throw new Error('归档文件路径无效');
    const info = await stat(source);
    if (!info.isFile() || info.size > 32 * 1024 * 1024) throw new Error('归档文件不可读：' + file);
    const bytes = await readFile(source);
    if (createHash('sha256').update(bytes).digest('hex') !== expected) throw new Error('归档文件内容已改变：' + file);
    const archived = path.join(store, file);
    await mkdir(path.dirname(archived), { recursive: true });
    const temporary = path.join(path.dirname(archived), '.' + randomUUID() + '.tmp');
    try {
      await writeFile(temporary, bytes, { flag: 'wx', mode: 0o600 });
      await rename(temporary, archived);
    } finally { await rm(temporary, { force: true }); }
    files.push({ source, path: archived, name: path.basename(file), bytes: bytes.length, sha256: expected });
    return bytes;
  };
  // Only parse a manifest which matches the digest emitted by the successful tool call.
  const manifest = JSON.parse((await collect('manifest.json', digest)).toString('utf8'));
  if (manifest.task_id !== taskId) throw new Error('交付清单与本轮任务不符');
  await collect('report.md', manifest.report_sha256);
  for (const entry of manifest.files) await collect(entry.file, entry.sha256);
  return files;
}

export async function archiveWorkDelivery(directory: string, projectDirectory: string, value: string): Promise<WorkDeliveryFile | undefined> {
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
    await rename(temporary, archived);
  } finally {
    await rm(temporary, { force: true });
  }
  return { source, path: archived, name, sha256, bytes: content.length };
}

export async function compareWorkFiles(before: WorkDeliveryFile | undefined, after: WorkDeliveryFile): Promise<WorkFileDiff> {
  if (before?.sha256 === after.sha256) return { message: '两版文件内容相同。' };
  if (Math.max(before?.bytes || 0, after.bytes) > 512 * 1024) return { message: '文件较大，可打开归档版本查看。' };
  const [oldBytes, newBytes] = await Promise.all([before ? readFile(before.path) : Buffer.alloc(0), readFile(after.path)]);
  if ([oldBytes, newBytes].some(bytes => bytes.includes(0) || !isUtf8(bytes)))
    return { message: '此文件无法按文本比较，可打开归档版本查看。' };
  const patch = createTwoFilesPatch(after.name, after.name, oldBytes.toString(), newBytes.toString(), undefined, undefined,
    { context: 3, timeout: 100, headerOptions: OMIT_HEADERS });
  if (patch === undefined) return { message: '改动较多，可分别打开两个版本查看。' };
  const lines = patch.split('\n').filter(Boolean);
  return { lines, added: lines.filter(line => line.startsWith('+')).length, removed: lines.filter(line => line.startsWith('-')).length };
}
