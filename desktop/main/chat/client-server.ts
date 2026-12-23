import { t } from '../locales/chat';
import type { ChatScene } from '../../shared/chat/scenes';
import {
  canonicalWorkCommand,
  workCliCommand,
  workCommands,
  workDocumentation,
} from '../work/commands';
import { MAX_CLIENT_RESPONSE_LENGTH, TOOL_APPROVAL_TIMEOUT_MS } from '../../shared/security';
import { createServer, type Server } from 'node:http';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { mkdir, rename, writeFile, rm } from 'node:fs/promises';
import path from 'node:path';

export interface ClientCommandRequest {
  endpoint: string;
  verb: string;
  args: string;
  sceneId?: string;
  scenes?: ChatScene[];
}
const cliCapabilities = new Map([['work', workCliCommand]]);

/** Local capability endpoint; never forwards requests from a different Being. */
export class ClientCommandServer {
  private server?: Server;
  private token = randomBytes(32).toString('hex');
  private pending = new Set<AbortController>();
  constructor(
    private file: string,
    private currentEndpoint: () => string | undefined,
    private execute: (request: ClientCommandRequest, signal: AbortSignal) => Promise<string>,
    private log?: (entry: object) => void,
  ) {}

  async start() {
    const server = createServer(async (request, response) => {
      const started = Date.now();
      let verb: string | undefined;
      let stage = 'authenticate';
      let code: string | number | undefined;
      const reply = (status: number, value: object) => {
        if ('error' in value || response.destroyed)
          this.log?.({
            event: 'client-command-failed',
            verb,
            stage,
            code,
            status,
            disconnected: response.destroyed,
            elapsedMs: Date.now() - started,
          });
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
        stage = 'parse';
        const chunks: Buffer[] = [];
        let size = 0;
        for await (const chunk of request) {
          const bytes = Buffer.from(chunk);
          chunks.push(bytes);
          size += bytes.length;
          if (size > 65536) {
            reply(413, { error: 'Request too large' });
            return;
          }
        }
        const data = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        if (
          !data ||
          typeof data.verb !== 'string' ||
          !/^[a-z][a-z0-9_-]{0,63}$/.test(data.verb) ||
          typeof data.args !== 'string' ||
          data.args.length >
            (['work', 'work-inspect', 'work-review', 'home-web'].includes(data.verb)
              ? 32000
              : [
                    'plugins',
                    'security-approve',
                    'sandbox-review',
                    'sandbox-access',
                    'sandbox-project',
                    'device-action',
                  ].includes(data.verb)
                ? 16000
                : 1024) ||
          (data.sceneId != null && (typeof data.sceneId !== 'string' || data.sceneId.length > 256))
        ) {
          reply(400, { error: 'Invalid client command' });
          return;
        }
        verb = data.verb;
        stage = 'validate';
        const endpoint = this.currentEndpoint();
        if (!endpoint || data.endpoint !== endpoint) {
          reply(409, { error: 'Being connection changed' });
          return;
        }
        // Inspection only classifies a request for the appropriate review.
        // It never enters the command executor, including for unknown inputs.
        const inspect = data.verb === 'work-inspect';
        const parseCli = cliCapabilities.get(inspect ? 'work' : data.verb);
        const tool = data.args.startsWith('tool ');
        if (parseCli && (tool || data.args === 'cli' || data.args.startsWith('cli '))) {
          const input = data.args.slice(tool ? 5 : 4);
          const invocation = parseCli(input, tool);
          if ('help' in invocation) {
            reply(200, {
              text: inspect ? JSON.stringify({ help: invocation.help }) : invocation.help,
            });
            return;
          }
          data.args = invocation.command;
        }
        if (inspect) {
          const help = workDocumentation(data.args);
          reply(200, {
            text: JSON.stringify(
              help === undefined ? { command: canonicalWorkCommand(data.args) } : { help },
            ),
          });
          return;
        }
        let timer: ReturnType<typeof setTimeout> | undefined;
        const workCommand = data.verb === 'work' ? data.args.trimStart().split(/\s+/, 1)[0] : '';
        const waitsForUser =
          data.verb === 'security-approve' ||
          data.verb === 'work-review' ||
          data.verb === 'sandbox-review' ||
          data.verb === 'device-action' ||
          (data.verb === 'scene' && /^cli\s+scene\s+delete(?:\s|$)/.test(data.args.trim())) ||
          [
            'add-project',
            'attach-directory',
            'start-with-files',
            'send-with-files',
            'steer-with-files',
          ].includes(workCommand) ||
          (Object.hasOwn(workCommands(), workCommand) && !!workCommands()[workCommand].confirm);
        const timeout = waitsForUser
          ? TOOL_APPROVAL_TIMEOUT_MS + 5000
          : data.verb === 'home-web'
            ? 35_000
            : 8000;
        const controller = new AbortController();
        this.pending.add(controller);
        const abort = () => controller.abort();
        response.once('close', abort);
        try {
          stage = 'execute';
          const text = await Promise.race([
            this.execute(data, controller.signal),
            // Return the dialog's expiry before the upstream 120s tool deadline.
            new Promise<never>((_, reject) => {
              timer = setTimeout(() => {
                stage = 'timeout';
                controller.abort();
                reject(new Error(waitsForUser ? t('dialogTimeout') : 'Client command timed out'));
              }, timeout);
            }),
          ]);
          stage = 'reply';
          if (this.currentEndpoint() !== endpoint) {
            reply(409, { error: 'Being connection changed' });
            return;
          }
          if (typeof text !== 'string' || text.length > MAX_CLIENT_RESPONSE_LENGTH)
            throw new Error('Client response too large');
          reply(200, { text });
        } finally {
          clearTimeout(timer);
          controller.abort();
          this.pending.delete(controller);
          response.off('close', abort);
        }
      } catch (error) {
        if (error && typeof error === 'object') {
          if ('status' in error && typeof error.status === 'number') code = error.status;
          if (
            'code' in error &&
            typeof error.code === 'string' &&
            /^[A-Z_0-9]{1,40}$/.test(error.code)
          )
            code = error.code;
        }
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
        JSON.stringify({ port: address.port, token: this.token }),
        { mode: 0o600 },
      );
      await rename(this.file + '.tmp', this.file);
    } catch (error) {
      await this.close();
      throw error;
    }
  }

  async close() {
    for (const controller of this.pending) controller.abort();
    this.server?.closeAllConnections();
    if (this.server) await new Promise<void>((resolve) => this.server!.close(() => resolve()));
    this.server = undefined;
    await rm(this.file, { force: true });
  }
}
