import { TOWN_ORIGIN } from '../desktop/shared/town/client';
import { townPairPrompt } from '../desktop/shared/town/pair-code';
import { t } from './locales';
import { loadDeployment, type WebDeployment } from './deployment';

export interface TownConnection {
  townOrigin: string;
  apiBase: string;
}
export function defaultTownConnection(config: WebDeployment, origin: string): TownConnection {
  if (config.townOrigin === null) throw Error(t('townConnectionClosed'));
  return {
    townOrigin: config.townOrigin || TOWN_ORIGIN,
    apiBase: config.apiBase || (config.mode === 'server' ? origin : ''),
  };
}
export async function loadTownConnection(): Promise<TownConnection> {
  return defaultTownConnection(await loadDeployment(), location.origin);
}
export function townRequestURL(connection: TownConnection, path: string): string {
  return (connection.apiBase ? connection.apiBase + '/town-api' : connection.townOrigin) + path;
}
export function townCredentialKey(connection: TownConnection, endpoint?: string): string {
  return 'town-web:town:' + JSON.stringify(connection) + (endpoint ? ':' + endpoint : '');
}
export function pairingPrompt(connection: TownConnection): string {
  return townPairPrompt().replace(TOWN_ORIGIN, connection.townOrigin);
}
