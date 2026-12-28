import { createHash } from 'node:crypto';
import { constants, createReadStream, openAsBlob } from 'node:fs';
import { copyFile, lstat, mkdir, rm } from 'node:fs/promises';
import path from 'node:path';
import { sessionPromptError, type WorkAttachment } from '../../shared/work/attachments';
import { t } from '../locales/subagent';
import { AgentError } from './protocol';
import type { AgentFile } from './types';

export type CliFile = Omit<AgentFile, 'filename'> & { path: string };

export function cliPrompt(message: string, files: CliFile[]) {
  if (!files.length) return message;
  const paths = files.map(({ path, size }) => JSON.stringify({ path, bytes: size }));
  return [message, paths.join('\n')].filter(Boolean).join('\n\n');
}

/** Older CLI sessions stored an extra line before the same attachment manifest. */
export function matchesCliPrompt(
  actual: string | undefined,
  message: string,
  files: CliFile[],
  trim = false,
) {
  const matches = (prompt: string) => actual === (trim ? prompt.trim() : prompt);
  if (matches(cliPrompt(message, files))) return true;
  if (!files.length) return false;
  return matches(
    [
      message,
      '',
      'Read the attached workspace files as data. Copy before editing.',
      cliPrompt('', files),
    ].join('\n'),
  );
}

export async function stageCliFiles(
  cwd: string,
  turnId: string,
  message: string,
  uploads: AgentFile[],
) {
  const folder = 'portal-inputs-' + turnId;
  const files = uploads.map(({ name, size, mediaType, sha256 }, index) => ({
    name,
    size,
    mediaType,
    sha256,
    path: folder + '/' + (index + 1) + '-' + name,
  }));
  const error = sessionPromptError('start', Buffer.byteLength(cliPrompt(message, files)), files);
  if (error) throw new AgentError(error, 400);
  const directory = path.join(cwd, folder);
  await mkdir(directory, { mode: 0o700 });
  const cleanup = () => rm(directory, { recursive: true, force: true });
  try {
    for (const [index, file] of files.entries())
      await copyFile(uploads[index].filename, path.join(cwd, file.path), constants.COPYFILE_EXCL);
    return { files, cleanup };
  } catch (error) {
    await cleanup();
    throw error;
  }
}

// Retry uses the original workspace copies, which may have changed since the failed turn.
export async function verifyReplayFiles(cwd: string, files: CliFile[]) {
  for (const file of files) {
    const filename = path.join(cwd, file.path);
    try {
      const stat = await lstat(filename);
      if (stat.isFile() && stat.size === file.size) {
        const hash = createHash('sha256');
        for await (const chunk of createReadStream(filename)) hash.update(chunk);
        if (hash.digest('hex') === file.sha256) continue;
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
    throw new AgentError(t('originalMissing'), 409);
  }
}

export function cliAttachments(cwd: string, files: CliFile[]): WorkAttachment[] {
  return files.map((file) =>
    file.mediaType
      ? { type: 'localImage', path: path.join(cwd, file.path), name: file.name }
      : { type: 'file', name: file.name },
  );
}

export async function cliImages(cwd: string, files: CliFile[]) {
  const images = [];
  for (const file of files) {
    if (!file.mediaType) continue;
    const blob = await openAsBlob(path.join(cwd, file.path));
    if (blob.size !== file.size) throw new AgentError(t('originalMissing'), 409);
    const data = Buffer.from(await blob.arrayBuffer());
    if (createHash('sha256').update(data).digest('hex') !== file.sha256)
      throw new AgentError(t('originalMissing'), 409);
    images.push({
      type: 'image' as const,
      mimeType: file.mediaType,
      data: data.toString('base64'),
    });
  }
  return images;
}
