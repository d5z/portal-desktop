import { t } from '../../locales/plugins';
import { llmPaths } from '../../../shared/llm';
import type { Settings } from '../../../shared/types';
import type { Connection } from '../../chat/connection';
import { resolveSubagentModel } from './subagent-model';
import type { DshModelCompatibility } from '../../../shared/plugins/dsh';

/** The current Being contract exposes configuration and conversational turns,
 * but no stateless generation endpoint accepting a plugin's system/messages. */
export async function inspectBeingModel(
  connected: boolean,
  request: (request: Request) => Promise<Response>,
): Promise<DshModelCompatibility> {
  if (!connected) return { supported: false, message: t('beingDisconnected') };
  try {
    const response = await request(
      new Request('beings://chat' + llmPaths.config, { signal: AbortSignal.timeout(10000) }),
    );
    if (!response.ok)
      return { supported: false, message: t('modelReadFailed', { status: response.status }) };
    const config = await response.json();
    if (typeof config.model !== 'string' || !config.model.trim())
      return { supported: false, message: t('modelMissing') };
    return {
      model: config.model,
      supported: false,
      message: t('modelChatOnly', { model: config.model }),
    };
  } catch {
    return { supported: false, message: t('modelCheckFailed') };
  }
}

/** Priority is Being, then subagent. The current Being contract cannot generate
 * independently, so its checked result always explains why fallback is needed. */
export async function resolvePluginModel(
  directory: string,
  settings: Settings,
  connected: boolean,
  request: (request: Request) => Promise<Response>,
  currentConnection?: () => Connection | null,
) {
  const connection = currentConnection?.();
  const being = await inspectBeingModel(connected, request);
  const fallback = await resolveSubagentModel(directory, settings, process.env, connection);
  if (currentConnection?.() !== connection)
    return { compatibility: { supported: false, message: t('beingDisconnected') } };
  return {
    ...fallback,
    compatibility: {
      ...fallback.compatibility,
      message: fallback.compatibility.supported
        ? t('modelFallback', { being: being.message, subagent: fallback.compatibility.message })
        : being.message + ' ' + fallback.compatibility.message,
    },
  };
}
