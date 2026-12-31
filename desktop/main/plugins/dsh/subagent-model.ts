import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { parse } from 'smol-toml';
import { HEART_PROXY_ENV } from '../../../shared/environment';
import type { Settings } from '../../../shared/types';
import {
  modelCompatibility,
  type DshModelCompatibility,
  type DshModelReason,
  type DshServiceConfig,
} from '../../../shared/plugins/dsh';
import { subagentGatewayOrigin, subagentGatewayPath } from '../../../shared/subagent/model';
import type { Connection } from '../../chat/connection';

/** Read the existing Portal model at the host boundary. Never return its key to the renderer. */
export async function resolveSubagentModel(
  directory: string,
  settings: Settings,
  env = process.env,
  connection?: Connection | null,
): Promise<{ compatibility: DshModelCompatibility; services?: DshServiceConfig }> {
  const unavailable = (reason: DshModelReason) => ({ compatibility: modelCompatibility(reason) });
  let document;
  try {
    document = parse(
      await readFile(
        settings.portalConfigPath || path.join(directory, 'desktop-portal.toml'),
        'utf8',
      ),
    );
  } catch (error) {
    return unavailable({
      key:
        (error as NodeJS.ErrnoException).code === 'ENOENT'
          ? 'subagentMissing'
          : 'subagentReadError',
    });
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
    return unavailable({ key: 'subagentMissing' });
  if (sub?.enabled === false) return unavailable({ key: 'subagentDisabled' });
  const model = sub?.model || {};
  const value = (key: string) =>
    typeof model[key] === 'string' ? (model[key] as string).trim() : '';
  const provider = value('provider'),
    modelId = value('model');
  const gatewayDefault = sub?.model_source === 'loom' && model.model === '';
  if (!provider || (!modelId && !gatewayDefault)) return unavailable({ key: 'subagentMissing' });
  const providers: Record<string, [string, string]> = {
    openai: ['https://api.openai.com/v1', 'OPENAI_API_KEY'],
    openrouter: ['https://openrouter.ai/api/v1', 'OPENROUTER_API_KEY'],
    groq: ['https://api.groq.com/openai/v1', 'GROQ_API_KEY'],
    xai: ['https://api.x.ai/v1', 'XAI_API_KEY'],
  };
  if (provider === 'portal-custom' ? value('api') !== 'openai-completions' : !providers[provider]) {
    return unavailable({ key: 'subagentProtocol', modelId, protocol: value('api') || provider });
  }
  const baseUrl =
    provider === 'portal-custom' ? value('base_url').replace(/\/+$/, '') : providers[provider][0];
  let url: URL;
  try {
    url = new URL(baseUrl);
  } catch {
    return unavailable({ key: 'subagentEndpoint' });
  }
  if (
    !['https:', 'http:'].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  )
    return unavailable({ key: 'subagentEndpoint' });
  const apiKey =
    value('api_key') || (provider === 'portal-custom' ? '' : env[providers[provider][1]] || '');
  // Plugins can resolve their configured API key. A Relay credential is private
  // to the managed gateway and Pi, so it cannot be exported to this service.
  const gateway = subagentGatewayOrigin + subagentGatewayPath(settings.being);
  const useGateway = sub?.model_source === 'loom' || (!sub?.model_source && baseUrl === gateway);
  if (
    useGateway &&
    (!connection?.token ||
      connection.authMode === 'relay_header' ||
      connection.endpoint !== settings.endpoint ||
      connection.token !== apiKey ||
      baseUrl !== gateway)
  )
    return unavailable({ key: 'subagentGatewayUnauthorized' });
  if (/[\r\n\0]/.test(apiKey)) return unavailable({ key: 'subagentCredentials' });
  if (!apiKey && provider !== 'portal-custom') return unavailable({ key: 'subagentKeyMissing' });
  return {
    compatibility: modelCompatibility({ key: 'subagentModel', modelId }),
    services: {
      provider: 'openai-compatible',
      model: modelId,
      baseUrl,
      apiKey,
      ...(useGateway && { heartEnv: HEART_PROXY_ENV }),
    },
  };
}
