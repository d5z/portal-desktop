import { isDeepStrictEqual } from 'node:util';
import { t } from '../locales/portal';
import type { SaveSettings, Snapshot } from '../../shared/types';
import type { RegisterHandler } from '../app/ipc';
import type { Exclusive } from '../app/mutations';
import type { PortalController } from './controller';
import { computerPermissions } from '../computer/native';
import { validateProfileChange } from '../subagent/profiles';
import { validateSubagentSetup } from '../subagent/setup';
import type { SubagentModelNetwork } from '../subagent/network';

import { defaultThinkingLevels, validSelfHostedModel } from '../../shared/subagent/model';

export function registerPortalIpc(options: {
  handle: RegisterHandler;
  exclusive: Exclusive;
  controller: PortalController;
  snapshot(): Snapshot;
  beforeSave(): void;
  setCommands?(enabled: boolean): Promise<boolean>;
  prepareWorkspace?(
    choice: NonNullable<SaveSettings['workspaceSelection']>,
    path: string,
  ): Promise<(apply: () => Promise<void>, restore: () => Promise<void>) => Promise<void>>;
  afterSave(): void | Promise<void>;
  afterProfileChange?(): void | Promise<void>;
  prepareConnection?(input: SaveSettings): Promise<((saved: boolean) => Promise<void>) | undefined>;
  network?: SubagentModelNetwork;
  isQuitting?(): boolean;
}) {
  const { handle, exclusive, controller } = options;
  handle('beings:connection-defaults', controller.connectionDefaults);
  const validate = (input: SaveSettings) => {
    // Validate before cancelling current grants or pairing, as in the original flow.
    if (!input || typeof input !== 'object' || Array.isArray(input))
      throw new Error(t('invalidSettings'));
    if (input.subagentEnabled !== undefined && typeof input.subagentEnabled !== 'boolean')
      throw new Error(t('invalidEnabled'));
    if (input.subagentInherit !== undefined && typeof input.subagentInherit !== 'boolean')
      throw new Error(t('invalidModelSource'));
    if (
      input.subagentConcurrency !== undefined &&
      (!Number.isSafeInteger(input.subagentConcurrency) || input.subagentConcurrency < 1)
    )
      throw new Error(t('invalidConcurrency'));
    if (
      input.subagentDefaultThinking !== undefined &&
      (input.subagentInherit !== true ||
        !defaultThinkingLevels.includes(input.subagentDefaultThinking))
    )
      throw new Error(t('chooseReasoning'));
    if (
      (input.subagentInherit === false && !input.subagentSetup) ||
      (input.subagentInherit === true && input.subagentSetup)
    )
      throw new Error(t('chooseModel'));
    const hosted = input.subagentSelfHostedModel;
    if (hosted !== undefined && (input.subagentInherit !== true || !validSelfHostedModel(hosted)))
      throw new Error(t('chooseModel'));
    if (input.subagentProfile !== undefined) {
      validateProfileChange(
        input.subagentProfile,
        !input.subagentSetup && input.subagentInherit === undefined,
      );
      if (input.connectionLink || input.subagentEnabled !== undefined)
        throw new Error(t('invalidSettings'));
    }
    if (input.subagentSetup) {
      validateSubagentSetup(input.subagentSetup);
      input.subagentSetup = {
        ...input.subagentSetup,
        model: input.subagentSetup.model.trim(),
        ...(input.subagentSetup.base_url ? { base_url: input.subagentSetup.base_url.trim() } : {}),
      };
    }
  };
  const save = (
    settings: SaveSettings | (() => SaveSettings),
    modelRequest?: typeof fetch,
    endpoint?: string,
  ) =>
    exclusive(async () => {
      if (options.isQuitting?.()) throw new Error(t('quitting'));
      if (controller.recoveryBlocked) throw new Error(t('recoveryBlocked'));
      if (endpoint !== undefined && options.snapshot().settings.endpoint !== endpoint)
        throw new Error(t('connectFirst'));
      const input = typeof settings === 'function' ? settings() : settings;
      if (input.subagentProfile) {
        await controller.save(input, modelRequest);
        await options.afterProfileChange?.();
        return options.snapshot();
      }
      if (options.setCommands && typeof input.allowExec === 'boolean') {
        const { settings: current, commandSavePending } = options.snapshot();
        if (
          (input.allowExec !== current.allowExec || (!input.allowExec && commandSavePending)) &&
          isDeepStrictEqual(input, { ...current, allowExec: input.allowExec }) &&
          (await options.setCommands(input.allowExec))
        )
          return options.snapshot();
      }
      const previous = input.workspaceSelection ? options.snapshot().settings : undefined;
      if (
        input.workspaceSelection &&
        (!options.prepareWorkspace ||
          input.connectionLink ||
          input.subagentSetup ||
          input.subagentInherit !== undefined ||
          input.subagentEnabled !== undefined)
      )
        throw new Error(t('invalidSettings'));
      const commitWorkspace = input.workspaceSelection
        ? await options.prepareWorkspace!(input.workspaceSelection, input.workspace)
        : undefined;
      const complete = await options.prepareConnection?.(input);
      let saved = false;
      try {
        options.beforeSave();
        const apply = () => controller.save(input, modelRequest);
        if (commitWorkspace && previous)
          await commitWorkspace(apply, () => controller.save(previous));
        else await apply();
        saved = true;
      } finally {
        await complete?.(saved);
      }
      await options.afterSave();
      return options.snapshot();
    });
  handle('beings:save', async (input: SaveSettings) => {
    validate(input);
    if (options.network && (input.subagentSetup || input.subagentInherit === true))
      throw new Error(t('chooseModel'));
    return save(input);
  });
  if (options.network) {
    options.network.save = save;
    handle('beings:subagent-network-prepare', async (input: SaveSettings) => {
      validate(input);
      if (!input.subagentSetup && !input.subagentInherit) throw new Error(t('chooseModel'));
      const { settings } = options.snapshot();
      if (input.subagentInherit && !input.subagentDefaultThinking)
        input.subagentDefaultThinking =
          (await controller.subagentConfig()).default_thinking ?? 'medium';
      return options.network!.prepare(input, settings);
    });
    handle('beings:subagent-network-result', (key: string) => options.network!.result(key));
  }
  handle('beings:portal-start', () => exclusive(() => controller.start()));
  handle('beings:portal-restart', () => exclusive(() => controller.start(true)));
  handle('beings:portal-force-start', () => exclusive(controller.forceStart));
  handle('beings:portal-stop', () => exclusive(controller.stop));
  handle('beings:computer-permission-status', () => computerPermissions());
  handle('beings:computer-permission-request', (permission) => {
    if (permission !== 'accessibility' && permission !== 'screenRecording')
      throw new Error(t('invalidComputerPermission'));
    return computerPermissions(permission);
  });
  // Route the built-in executor switch through the same serialized save,
  // cancellation and rollback path as the desktop capability setting.
  return async (endpoint: string, enabled: boolean) => {
    await save(
      () => ({ ...options.snapshot().settings, subagentEnabled: enabled }),
      undefined,
      endpoint,
    );
  };
}
