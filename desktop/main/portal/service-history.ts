import { readFile, readdir, realpath, rmdir } from 'node:fs/promises';
import path from 'node:path';
import { removeFile as rm } from '../platform/file-operations';
import type { Settings } from '../../shared/types';
import { portalBinaryName, serviceDirectory } from './executable';
import { launchAgent, macConnectionExport } from './runner';
import { contentHash, type Service, type ServiceRegistration } from './service-record';
import { portalRuntimeId, prunePortalRuntimes } from './task-runtime';

export function retainedServices(
  current: Service | null,
  pendingInstall: Service[],
): ServiceRegistration[] {
  return (current ? [current, ...pendingInstall] : pendingInstall).flatMap((service) =>
    service.rollback ? [service, service.rollback] : [service],
  );
}
export async function protectedServicePaths(retained: ServiceRegistration[], settings?: Settings) {
  const paths = new Set<string>();
  for (const file of [
    settings?.portalConfigPath,
    settings?.portalBinary,
    settings?.workspace,
    ...retained.flatMap((service) => [
      service.configPath,
      service.cwd,
      service.environment?.HEART_PORTAL_RUNTIME_DIR,
    ]),
  ]) {
    if (file) {
      paths.add(path.resolve(file));
      paths.add(await realpath(file).catch(() => path.resolve(file)));
    }
  }
  return paths;
}

export async function pruneMacHistory(
  directory: string,
  current: Service,
  previous: Service | null,
  settings: Settings,
  pendingInstall: Service[],
) {
  const runtimeDirectory = serviceDirectory(directory);
  // A crash during enable can leave launchd ahead of the on-disk service record.
  // Its registered runner must never be removed as a historical generation.
  if ((await readFile(current.file, 'utf8')) !== launchAgent(current.label, current.root)) return;
  const retained = retainedServices(current, pendingInstall);
  const protectedPaths = await protectedServicePaths(retained, settings);
  const canonicalDirectory = await realpath(runtimeDirectory);
  for (const entry of await readdir(runtimeDirectory, { withFileTypes: true })) {
    if (!entry.isDirectory() || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(entry.name))
      continue;
    const root = path.join(runtimeDirectory, entry.name);
    if (retained.some((service) => service.root === root)) continue;
    const canonicalRoot = path.join(canonicalDirectory, entry.name);
    const keep = (file: string) =>
      protectedPaths.has(path.join(root, file)) ||
      protectedPaths.has(path.join(canonicalRoot, file));
    const runner = path.join(root, 'run.sh');
    const script = await readFile(runner, 'utf8').catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') throw error;
      return '';
    });
    // UUID alone is not proof of ownership, especially in an older profile.
    if (
      !script.includes('HEART_PORTAL_CLIENT_MANAGED=1') ||
      !script.includes(macConnectionExport(root))
    )
      continue;
    // Preserve imported/edited TOMLs and any files the user put here. Only
    // remove a generated TOML when its bytes still match Desktop's original.
    const config = path.join(root, 'portal.toml');
    const retired = previous?.root === root ? previous : previous?.rollback;
    if (retired?.root === root && retired.generatedConfigHash && !keep('portal.toml')) {
      const contents = await readFile(config, 'utf8').catch((error: NodeJS.ErrnoException) => {
        if (error.code !== 'ENOENT') throw error;
        return undefined;
      });
      if (contents !== undefined && contentHash(contents) === retired.generatedConfigHash)
        await rm(config);
    }
    const files = [
      portalBinaryName('darwin'),
      'connection.url',
      'runtime-bundle.json',
      'portal.log',
      'portal.err.log',
      'portal.log.previous',
      'portal.err.log.previous',
      'supervisor.log',
      'supervisor.err.log',
      '.portal-connection-status.json',
      '.portal-ready.json',
      '.portal-status-nonce',
      '.portal-launch-nonce',
      '.portal-subagent-status.json',
      '.portal-work.json',
      '.portal-start-failure',
      '.portal-start-attempt',
      'run.sh',
    ];
    for (const file of files) {
      const target = path.join(root, file);
      if (!keep(file)) await rm(target, { force: true });
    }
    if (!keep('.'))
      await rmdir(root).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== 'ENOTEMPTY') throw error;
      });
  }
  const runtimes = new Set(retained.map((service) => service.runtimeId));
  if (!settings.backgroundEnabled) runtimes.add(await portalRuntimeId(settings.portalBinary));
  await prunePortalRuntimes(directory, runtimes, protectedPaths);
}
