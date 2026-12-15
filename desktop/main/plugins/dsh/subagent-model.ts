import { t } from '../../locales/plugins';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { parse } from 'smol-toml';
import type { Settings } from '../../../shared/types';
import type { DshModelCompatibility, DshServiceConfig } from '../../../shared/plugins/dsh';
import { subagentGatewayOrigin, subagentGatewayPath } from '../../../shared/subagent/model';
import type { Connection } from '../../chat/connection';

/** Read the existing Portal model at the host boundary. Never return its key to the renderer. */
export async function resolveSubagentModel(
  directory: string,
  settings: Settings,
  env = process.env,
  connection?: Connection | null,
): Promise<{ compatibility: DshModelCompatibility; services?: DshServiceConfig }> {
  const unavailable = (message: string) => ({ compatibility: { supported: false, message } });
  let document;
  try {
    document = parse(
      await readFile(
        settings.portalConfigPath || path.join(directory, 'desktop-portal.toml'),
        'utf8',
      ),
    );
  } catch (error) {
    return unavailable(
      (error as NodeJS.ErrnoException).code === 'ENOENT'
        ? t('subagentMissing')
        : t('subagentReadError'),
    );
  }
  const sub = document.subagent as
    | {
        enabled?: boolean;
        inherited_from?: string;
        model_source?: string;
        model?: Record<string, unknown>;
      }
    | undefined;
  if (sub?.inherited_from !== undefined && sub.inherited_from !== settings.endpoint)
    return unavailable(t('subagentMissing'));
  if (sub?.enabled === false) return unavailable(t('subagentDisabled'));
  const model = sub?.model || {};
  const value = (key: string) =>
    typeof model[key] === 'string' ? (model[key] as string).trim() : '';
  const provider = value('provider'),
    modelId = value('model');
  if (!provider || !modelId) return unavailable(t('subagentMissing'));
  const providers: Record<string, [string, string]> = {
    openai: ['https://api.openai.com/v1', 'OPENAI_API_KEY'],
    openrouter: ['https://openrouter.ai/api/v1', 'OPENROUTER_API_KEY'],
    groq: ['https://api.groq.com/openai/v1', 'GROQ_API_KEY'],
    xai: ['https://api.x.ai/v1', 'XAI_API_KEY'],
  };
  if (provider === 'portal-custom' ? value('api') !== 'openai-completions' : !providers[provider]) {
    return unavailable(t('subagentProtocol', { modelId, protocol: value('api') || provider }));
  }
  const baseUrl =
    provider === 'portal-custom' ? value('base_url').replace(/\/+$/, '') : providers[provider][0];
  let url: URL;
  try {
    url = new URL(baseUrl);
  } catch {
    return unavailable(t('subagentEndpoint'));
  }
  if (
    !['https:', 'http:'].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  )
    return unavailable(t('subagentEndpoint'));
  const apiKey =
    value('api_key') || (provider === 'portal-custom' ? '' : env[providers[provider][1]] || '');
  // A saved gateway belongs to the verified Loom binding. A relay grant cannot
  // authorize it, even if the same account returns to the same Being.
  const gateway = subagentGatewayOrigin + subagentGatewayPath(settings.being);
  if (
    (sub?.model_source === 'loom' || (!sub?.model_source && baseUrl === gateway)) &&
    (!connection?.token ||
      connection.authMode === 'relay_header' ||
      connection.endpoint !== settings.endpoint ||
      connection.token !== apiKey ||
      baseUrl !== gateway)
  )
    return unavailable(t('subagentGatewayUnauthorized'));
  if (/[\r\n\0]/.test(apiKey)) return unavailable(t('subagentCredentials'));
  if (!apiKey && provider !== 'portal-custom') return unavailable(t('subagentKeyMissing'));
  return {
    compatibility: { model: modelId, supported: true, message: t('subagentModel', { modelId }) },
    services: { provider: 'openai-compatible', model: modelId, baseUrl, apiKey },
  };
}
