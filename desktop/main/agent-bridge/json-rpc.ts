import { spawn } from 'node:child_process';
import { createConnection } from 'node:net';
import { createInterface } from 'node:readline';
import WebSocket from 'ws';
import { AgentError, agentNoReply, agentUnreachable } from './types';

type Frame = { id?: number | string; method?: string; params?: any; result?: unknown; error?: { code: number; message: string } };
type Connection = { write(frame: string): void; close(): void };
/** Request correlation for local stdio and the native app-server control socket. */
export class JsonRpcProcess {
  private connection?: Connection;
  private nextId = 0;
  private pending = new Map<number, { resolve(value: any): void; reject(error: Error): void; timer: NodeJS.Timeout }>();
  /** How long a request waits for its answer, in milliseconds. */
  patience = 30000;
  closed: () => void = () => {};
  notification: (method: string, params: any) => void = () => {};
  serverRequest: (method: string, params: any) => Promise<unknown> = async method => { throw new AgentError(`Unsupported agent request: ${method}`); };
  start(command: string, args: string[]) {
    const child = spawn(command, args, { stdio: 'pipe', windowsHide: true });
    const connection = this.connection = { write: frame => { child.stdin.write(frame + '\n'); }, close: () => { child.kill(); } };
    // Credentials or model payloads can occur on stderr; never forward it to UI/logs.
    child.stderr.resume();
    createInterface({ input: child.stdout }).on('line', line => this.receive(connection, line));
    // The executor's process did not start.
    child.once('error', error => { if (this.connection === connection) this.close(agentUnreachable(error)); });
    child.once('exit', () => { if (this.connection === connection) this.close(); });
  }
  async openSocket(path: string) {
    const socket = new WebSocket('ws://localhost/rpc', {
      createConnection: () => createConnection(path), handshakeTimeout: 2500, perMessageDeflate: false, maxPayload: 0,
    });
    await new Promise<void>((resolve, reject) => { socket.once('open', resolve); socket.once('error', reject); });
    const connection = this.connection = { write: frame => socket.send(frame), close: () => socket.close() };
    socket.on('message', data => this.receive(connection, data.toString()));
    socket.on('error', error => { if (this.connection === connection) this.close(agentUnreachable(error)); });
    socket.once('close', () => { if (this.connection === connection) this.close(); });
  }
  private receive(connection: Connection, text: string) {
    if (this.connection !== connection) return;
    let frame: Frame;
    try { frame = JSON.parse(text); } catch { this.close(new AgentError('Agent returned invalid JSON-RPC.')); return; }
    if (frame.method && frame.id !== undefined) {
      void this.serverRequest(frame.method, frame.params).then(result => { if (this.connection === connection) this.write({ id: frame.id, result }); },
        error => { if (this.connection === connection) this.write({ id: frame.id, error: { code: -32603, message: (error as Error).message } }); });
    } else if (frame.method) this.notification(frame.method, frame.params);
    else if (typeof frame.id === 'number') {
      const pending = this.pending.get(frame.id);
      if (!pending) return;
      clearTimeout(pending.timer); this.pending.delete(frame.id);
      if (frame.error) pending.reject(new AgentError(frame.error.message, 502, JSON.stringify(frame.error)));
      else pending.resolve(frame.result);
    }
  }
  private write(frame: object) { this.connection?.write(JSON.stringify({ jsonrpc: '2.0', ...frame })); }
  notify(method: string, params?: unknown) { this.write({ method, params }); }
  request<T>(method: string, params: unknown): Promise<T> {
    if (!this.connection) return Promise.reject(agentUnreachable(new AgentError('Agent is not connected.', 503)));
    const id = ++this.nextId;
    return new Promise((resolve, reject) => {
      // The executor is connected and did not answer in time: it was reached, so this is not a failed connection.
      const timer = setTimeout(() => { this.pending.delete(id); reject(agentNoReply(`等了 ${this.patience / 1000} 秒，执行器没有回这一句：${method}`)); }, this.patience);
      this.pending.set(id, { resolve, reject, timer }); this.write({ id, method, params });
    });
  }
  private fail(error: Error) { for (const value of this.pending.values()) { clearTimeout(value.timer); value.reject(error); } this.pending.clear(); }
  /** Without an error of its own the connection is simply gone: the process exited or the socket closed. */
  close(error: Error = agentUnreachable(new AgentError('Agent connection closed.'))) {
    const connection = this.connection; this.connection = undefined;
    connection?.close(); this.fail(error); this.closed();
  }
}
