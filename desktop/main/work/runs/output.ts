import { createHash, randomUUID } from 'node:crypto';
import { mkdir, realpath } from 'node:fs/promises';
import path from 'node:path';
import { workDirectoryKey, type WorkItem } from '../../../shared/work/domain';
import { AgentError } from '../../agent-bridge/protocol';
import { t } from '../../locales/work';

/** Only the host allocates output directories. Never descend through a redirected parent. */
export async function allocateDeliveryDirectory(
  projectDirectory: string,
  endpoint: string,
  itemId: string,
  key = randomUUID(),
) {
  const profile = createHash('sha256').update(endpoint).digest('hex');
  let directory = await realpath(projectDirectory);
  for (const part of ['outputs', profile, itemId, key]) {
    directory = path.join(directory, part);
    await mkdir(directory, { recursive: true, mode: 0o700 });
    if (workDirectoryKey(await realpath(directory)) !== workDirectoryKey(directory))
      throw new AgentError(t('defaultDirectoryMoved'), 403);
  }
  return directory;
}

export function bindDeliveryDirectory(item: WorkItem, directory: string, internalId?: string) {
  item.deliveryDirectory = path.dirname(directory);
  // Native turns reuse their task ID and carry the exact directory on their pending receipt.
  if (internalId) (item.runDeliveryDirectories ??= {})[internalId] = directory;
}
