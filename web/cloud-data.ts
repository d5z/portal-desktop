import type { CloudDataSource } from '../desktop/renderer/home/components/cloud-data';
import { PrivacyError } from '../desktop/renderer/home/services/privacy';
import { HOME_BASE_URL, type HomeOperation } from '../desktop/shared/home/api';
import {
  impactFor,
  privacyRoutes,
  uuidPattern,
  type ResourceProgress,
} from '../desktop/shared/home/privacy';
import type { WebConnection } from './connection';
import { appIdentity, computerRequest, homeResponse } from './home';
import { portalResponse } from './portal';

function progress(value: unknown): ResourceProgress | undefined {
  if (!value || typeof value !== 'object') return;
  const { action, id, phase, status, error_code } = value as Partial<ResourceProgress>;
  if (
    !action ||
    !['close_computer', 'reopen_computer', 'close_filesystem', 'reopen_filesystem'].includes(
      action,
    ) ||
    typeof id !== 'string' ||
    !uuidPattern.test(id) ||
    typeof phase !== 'string' ||
    typeof status !== 'string' ||
    !(error_code === null || typeof error_code === 'string')
  )
    return;
  return { id, action, phase, status, error_code };
}

function privacyError(error: unknown): never {
  const code = error instanceof Error && 'code' in error ? error.code : undefined;
  const status = error instanceof Error && 'status' in error ? error.status : undefined;
  throw new PrivacyError(
    typeof code === 'string' ? code : 'network',
    typeof status === 'number' ? status : 0,
  );
}

export function webCloudData(connection: WebConnection): CloudDataSource {
  const account = connection.portalAccount;
  let context = '';
  let receipt: ResourceProgress | undefined;
  let unsaved = false;

  // Scope receipts to this tab, Home, account and Being. Never persist the request body.
  async function read(signal: AbortSignal) {
    const me = await appIdentity(connection, signal).catch(privacyError);
    signal.throwIfAborted();
    if (!me.being?.id) throw new PrivacyError('home_session_changed', 409);
    if (
      me.lifecycle &&
      (typeof me.lifecycle.computer !== 'string' || typeof me.lifecycle.filesystem !== 'string')
    )
      throw new PrivacyError('invalid_response', 502);
    const key =
      'being:resource:' +
      JSON.stringify([account?.portal.api ?? HOME_BASE_URL, me.user.id, me.being.id]);
    if (context && context !== key) throw new PrivacyError('home_session_changed', 409);
    if (!context) {
      context = key;
      try {
        receipt = progress(JSON.parse(sessionStorage.getItem(key) ?? 'null'));
      } catch {
        // Storage can be unavailable. Continue tracking the live response in this panel.
      }
    }
    return me;
  }

  function save(next?: ResourceProgress) {
    receipt = next;
    try {
      if (next) sessionStorage.setItem(context, JSON.stringify(next));
      else sessionStorage.removeItem(context);
      unsaved = false;
    } catch {
      unsaved = !!next;
    }
  }

  return {
    async refresh(signal) {
      let me = await read(signal);
      let current = receipt;
      if (receipt?.action.endsWith('_computer')) {
        const task = await computerRequest<HomeOperation>(
          connection,
          '/v1/me/computer/operations/' + receipt.id,
          signal,
        ).catch(privacyError);
        signal.throwIfAborted();
        if (task.id !== receipt.id) throw new PrivacyError('invalid_response', 502);
        current = progress({
          ...receipt,
          status: task.status,
          error_code: task.error_code ?? null,
        });
        if (!current) throw new PrivacyError('invalid_response', 502);
        if (current.status === 'succeeded') me = await read(signal);
      } else {
        const operation = progress(me.lifecycle?.operation);
        if (
          operation?.action.endsWith('_filesystem') &&
          (!receipt || (receipt.id === operation.id && receipt.action === operation.action))
        ) {
          current = operation;
        }
      }
      if (receipt && current) {
        const status = current.action.endsWith('_computer')
          ? me.lifecycle?.computer
          : me.lifecycle?.filesystem;
        const applied = status === (current.action.startsWith('close_') ? 'closed' : 'enabled');
        if (current.status === 'succeeded' && applied) {
          save();
          current = undefined;
        } else if (current.status === 'failed' || current.status === 'blocked') {
          save();
        } else if (unsaved) save(current);
      }
      return {
        binding: 'matched',
        contextVersion: context,
        username: typeof me.username === 'string' ? me.username : undefined,
        lifecycle: me.lifecycle,
        resourceProgress: current,
        resourceUnsaved: unsaved,
      };
    },

    async submit(expected, action, body, signal) {
      const me = await read(signal);
      if (expected !== context || me.lifecycle?.revision !== body.revision)
        throw new PrivacyError('stale_revision', 409);
      if (!impactFor(me.lifecycle, action)) throw new PrivacyError('invalid_transition', 409);
      const [path, method] = privacyRoutes[action];
      const key = crypto.randomUUID();
      const response = await (
        account
          ? portalResponse(account.portal, path, signal, account.user, body, method, { key })
          : homeResponse(path, signal, method, body, key)
      ).catch(privacyError);
      const accepted = response?.status === 202 && progress(await response.json());
      signal.throwIfAborted();
      if (!accepted || accepted.action !== action) throw new PrivacyError('invalid_response', 502);
      // Follow only the known operations route, never an arbitrary Location.
      save(accepted);
    },
  };
}
