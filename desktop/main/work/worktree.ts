import { t } from '../locales/work';
import { execFile } from 'node:child_process';
import { mkdir, readFile, realpath, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { AgentError } from '../agent-bridge/protocol';
import { workDirectoryKey, worktreeFolderName, type WorkItem } from '../../shared/work/domain';

const exec = promisify(execFile);

export async function linkedWorktreeCommonDir(directory: string) {
  const gitFile = path.join(directory, '.git');
  const pointer = await readFile(gitFile, 'utf8').catch(() => '');
  const target = /^gitdir: (.+)$/.exec(pointer.trimEnd())?.[1];
  if (!target) return;
  const admin = path.resolve(directory, target);
  const [common, backlink] = await Promise.all([
    readFile(path.join(admin, 'commondir'), 'utf8').catch(() => ''),
    readFile(path.join(admin, 'gitdir'), 'utf8').catch(() => ''),
  ]);
  if (!common.trim() || !backlink.trim()) return;
  const root = path.resolve(admin, common.trim());
  if (
    workDirectoryKey(path.dirname(admin)) === workDirectoryKey(path.join(root, 'worktrees')) &&
    workDirectoryKey(path.resolve(admin, backlink.trim())) === workDirectoryKey(gitFile)
  )
    return root;
}

type WorktreeTask = Pick<WorkItem, 'id' | 'title' | 'workspace'>;
const preparing = new Map<string, Promise<NonNullable<WorkItem['workspace']>>>();

// Branch setup can write .git/config. Only serialize preparation in the same
// project, leaving the tasks themselves free to run in parallel.
export async function prepareTaskWorktree(project: string, item: WorktreeTask) {
  const key = workDirectoryKey(project);
  const previous = preparing.get(key);
  const prepare = () => openTaskWorktree(project, item);
  const current = previous ? previous.then(prepare, prepare) : prepare();
  preparing.set(key, current);
  try {
    return await current;
  } finally {
    if (preparing.get(key) === current) preparing.delete(key);
  }
}

async function openTaskWorktree(project: string, item: WorktreeTask) {
  const git = async (...args: string[]) =>
    (await exec('git', ['-C', project, ...args], { windowsHide: true })).stdout;
  const top = await git('rev-parse', '--show-toplevel').catch(() => '');
  if (!top || path.relative(project, top.trimEnd()) !== '')
    throw new AgentError(t('gitRootRequired'), 422);
  const label = item.title
    .replace(/[^\p{L}\p{N}]+/gu, '-')
    .slice(0, 32)
    .replace(/^-|-$/g, '');
  const branch = item.workspace?.branch || `being/${label || 'task'}-${item.id.slice(-12)}`;
  const parent = path.join(project, worktreeFolderName);
  const directory = path.join(parent, item.id);
  const registered = (await git('worktree', 'list', '--porcelain', '-z'))
    .split('\0\0')
    .map((record) => record.split('\0'))
    .find((fields) => path.relative(directory, fields[0].slice(9)) === '');
  if (
    registered?.includes('branch refs/heads/' + branch) &&
    !registered.some((field) => field.startsWith('prunable')) &&
    (await realpath(directory).catch(() => '')) === directory
  )
    return { directory, branch };
  if (registered || item.workspace) throw new AgentError(t('worktreeChanged'), 422);

  await git('rev-parse', '--verify', 'HEAD').catch(() => {
    throw new AgentError(t('initialCommitRequired'), 422);
  });
  await mkdir(parent, { recursive: true });
  if ((await realpath(parent)) !== parent) throw new AgentError(t('worktreeDirectoryMoved'), 422);
  await writeFile(path.join(parent, '.gitignore'), '*\n', { flag: 'wx' }).catch((error) => {
    if (error.code !== 'EEXIST') throw error;
  });
  await git('worktree', 'add', '-b', branch, directory, 'HEAD');
  return { directory, branch };
}
