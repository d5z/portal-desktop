import type { CapabilityCall, ClientCommandRequest } from '../../shared/capabilities/types';
import type { ClientCapabilityRuntime } from '../capabilities/runtime';
import { maxComputerResponse } from '../../shared/capabilities/limits';
import { createServer, type Server } from 'node:http';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { mkdir, rename, writeFile, rm } from 'node:fs/promises';
import path from 'node:path';

function validCall(call: CapabilityCall): boolean {
  if (
    !call ||
    typeof call !== 'object' ||
    Object.keys(call).some(
      (key) =>
        !['capability', 'operation', 'input', 'id', 'command', 'allowExec', 'supervised'].includes(
          key,
        ),
    ) ||
    typeof call.allowExec !== 'boolean' ||
    typeof call.supervised !== 'boolean' ||
    (call.capability !== undefined && typeof call.capability !== 'string')
  )
    return false;
  const { capability, operation, input, id, command } = call;
  if (capability === undefined)
    return operation == null && input == null && id == null && command === undefined;
  if (!/^[a-z][a-z0-9_-]{0,63}$/.test(capability)) return false;
  if (command !== undefined)
    return (
      typeof command === 'string' &&
      command.length <= 32000 &&
      operation == null &&
      input == null &&
      id == null
    );
  if (
    operation != null &&
    (typeof operation !== 'string' ||
      !/^[a-z]+(?:\.[a-z]+(?:-[a-z]+)*)?(?:\.help)?$/.test(operation))
  )
    return false;
  if (id != null && (typeof id !== 'string' || !/^\S+$/.test(id) || input != null)) return false;
  if (input != null && (typeof input !== 'object' || Array.isArray(input))) return false;
  return (
    (!!operation?.includes('.') && !operation.endsWith('.help')) ||
    (id == null && !Object.keys(input ?? {}).length)
  );
}

const privateLimits = {
  'device-action': 16000,
  'chat-active': 1024,
  'sandbox-review': 16000,
  'sandbox-access': 16000,
  'sandbox-project': 16000,
  'sandbox-active': 1024,
  'security-approve': 16000,
  'file-trash': 16000,
  'home-web': 32000,
  'workdir-check': 32000,
} as const;

export type HostCommands = Record<
  keyof typeof privateLimits,
  (request: ClientCommandRequest, signal: AbortSignal) => Promise<string>
>;

/** Local capability endpoint; never forwards requests from a different Being. */
export class ClientCommandServer {
  private server?: Server;
  private token = randomBytes(32).toString('hex');
  private generation = 0;
  private pending = new Set<AbortController>();
  constructor(
    private file: string,
    private currentEndpoint: () => string | undefined,
    private host: Partial<HostCommands>,
    private runtime?: ClientCapabilityRuntime,
  ) {}

  invalidate() {
    this.generation++;
    for (const controller of this.pending) controller.abort();
  }

  async start() {
    const server = createServer(async (request, response) => {
      const generation = this.generation;
      const reply = (status: number, value: object) => {
        if (!response.destroyed) {
          response.writeHead(status, {
            'content-type': 'application/json',
            'cache-control': 'no-store',
          });
          response.end(JSON.stringify(value));
        }
      };
      const authorization = Buffer.from(request.headers.authorization || '');
      const expected = Buffer.from(`Bearer ${this.token}`);
      if (
        request.method !== 'POST' ||
        request.url !== '/command' ||
        request.headers.origin ||
        authorization.length !== expected.length ||
        !timingSafeEqual(authorization, expected)
      ) {
        reply(403, { error: 'Unauthorized client request' });
        return;
      }
      try {
        const chunks: Buffer[] = [];
        let size = 0;
        for await (const chunk of request) {
          const bytes = Buffer.from(chunk);
          chunks.push(bytes);
          size += bytes.length;
          if (size > 256 * 1024) {
            reply(413, { error: 'Request too large' });
            return;
          }
        }
        const raw = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        const rpc = raw?.verb === 'capability';
        const verb = raw?.verb;
        const hostCommand =
          typeof verb === 'string' && Object.hasOwn(privateLimits, verb)
            ? (verb as keyof HostCommands)
            : undefined;
        const execute = hostCommand && this.host[hostCommand];
        const taskId = raw?.taskId;
        const submission = raw?.submission;
        if (
          (submission !== undefined &&
            (!rpc ||
              raw.call?.capability !== 'work' ||
              !raw.sceneId ||
              typeof submission?.id !== 'string' ||
              !submission.id ||
              typeof submission.manual !== 'boolean' ||
              (submission.completion !== undefined &&
                (submission.manual ||
                  typeof submission.completion?.taskId !== 'string' ||
                  !/^sub_[a-zA-Z0-9_-]{1,160}$/.test(submission.completion.taskId) ||
                  typeof submission.completion.subject !== 'string' ||
                  !submission.completion.subject)) ||
              typeof submission.summary !== 'string' ||
              !submission.summary.trim() ||
              Array.from(submission.summary).length > 160)) ||
          (raw?.sceneId != null && (typeof raw.sceneId !== 'string' || raw.sceneId.length > 256)) ||
          (taskId != null &&
            (!rpc ||
              raw.call?.capability !== 'computer' ||
              typeof taskId !== 'string' ||
              !/^sub_[a-zA-Z0-9_-]{1,160}$/.test(taskId))) ||
          (rpc
            ? !this.runtime || !validCall(raw.call)
            : !hostCommand ||
              !execute ||
              typeof raw.args !== 'string' ||
              raw.args.length > privateLimits[hostCommand])
        ) {
          reply(400, { error: 'Invalid client command' });
          return;
        }
        const endpoint = this.currentEndpoint();
        if (generation !== this.generation || !endpoint || raw.endpoint !== endpoint) {
          reply(409, { error: 'Being connection changed' });
          return;
        }
        const sceneId = raw.sceneId ?? undefined;
        const controller = new AbortController();
        this.pending.add(controller);
        const abort = () => controller.abort();
        response.once('close', abort);
        try {
          const text = rpc
            ? await this.runtime!.invoke(raw.call, {
                caller: taskId ? 'subagent' : 'heart',
                taskId: taskId ?? undefined,
                submission,
                endpoint,
                sceneId,
                generation,
                signal: controller.signal,
              })
            : await execute!(
                { endpoint, sceneId, verb: raw.verb, args: raw.args },
                raw.verb === 'home-web'
                  ? AbortSignal.any([controller.signal, AbortSignal.timeout(35000)])
                  : controller.signal,
              );
          if (generation !== this.generation || this.currentEndpoint() !== endpoint) {
            reply(409, { error: 'Being connection changed' });
            return;
          }
          const limit = rpc && raw.call.capability === 'computer' ? maxComputerResponse : 256_000;
          if (typeof text !== 'string' || text.length > limit)
            throw new Error('Client response too large');
          reply(200, { text });
        } finally {
          controller.abort();
          this.pending.delete(controller);
          response.off('close', abort);
        }
      } catch (error) {
        reply(200, { error: error instanceof Error ? error.message : 'Client command failed' });
      }
    });
    server.requestTimeout = 10_000;
    server.headersTimeout = 10_000;
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', resolve);
    });
    this.server = server;
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Client server did not bind');
    try {
      await mkdir(path.dirname(this.file), { recursive: true, mode: 0o700 });
      await writeFile(
        this.file + '.tmp',
        JSON.stringify({
          port: address.port,
          token: this.token,
          capabilityProtocol: this.runtime ? 2 : undefined,
          computerProtocol: this.runtime?.has('computer') ? 1 : undefined,
        }),
        { mode: 0o600 },
      );
      await rename(this.file + '.tmp', this.file);
    } catch (error) {
      await this.close();
      throw error;
    }
  }

  async close() {
    this.invalidate();
    this.server?.closeAllConnections();
    if (this.server) await new Promise<void>((resolve) => this.server!.close(() => resolve()));
    this.server = undefined;
    await rm(this.file, { force: true });
  }
}
