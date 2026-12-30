import { createHash, randomUUID } from 'node:crypto';
import { mkdir, realpath } from 'node:fs/promises';
import path from 'node:path';
import { workDirectoryKey, type WorkItem } from '../../../shared/work/domain';
import { workOutputDirectoryPrompt } from '../../../shared/work/prompts';
import { AgentError } from '../../agent-bridge/protocol';
import { t } from '../../locales/work';

/** Measure the exact prompt without creating anything until the complete brief fits. */
export async function planDeliveryDirectory(
  projectDirectory: string,
  endpoint: string,
  itemId: string,
  key = randomUUID(),
) {
  const profile = createHash('sha256').update(endpoint).digest('hex');
  const root = await realpath(projectDirectory);
  const parts = ['outputs', profile, itemId, key];
  return {
    prompt: workOutputDirectoryPrompt(path.join(root, ...parts)),
    async create() {
      // Never descend through a redirected parent.
      let directory = root;
      for (const part of parts) {
        directory = path.join(directory, part);
        await mkdir(directory, { recursive: true, mode: 0o700 });
        if (workDirectoryKey(await realpath(directory)) !== workDirectoryKey(directory))
          throw new AgentError(t('defaultDirectoryMoved'), 403);
      }
      return directory;
    },
  };
}

export function bindDeliveryDirectory(item: WorkItem, directory: string, internalId?: string) {
  item.deliveryDirectory = path.dirname(directory);
  // Native turns reuse their task ID and carry the exact directory on their pending receipt.
  if (internalId) (item.runDeliveryDirectories ??= {})[internalId] = directory;
}
