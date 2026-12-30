import { ChatEventDecoder, PROGRESS_EVENTS } from '../../shared/chat/sse';
import type { Connection } from './connection';
import { sceneKey } from './scene-guide';

interface Transport {
  order: number;
  owner?: string;
  sender?: string | null;
  id?: string;
  shared: boolean;
}

interface Input {
  transport?: Transport;
  controller: AbortController;
  grant?: AbortController;
}

function retire(input: Input) {
  input.controller.abort();
  input.grant?.abort();
}

function parse(text: string) {
  try {
    return JSON.parse(text);
  } catch {
    // An invalid upstream frame still belongs to the original reader.
    return undefined;
  }
}

// A shared reader can carry several rooms. Each gets its own revocation signal.
// Only a validated live send can supply a grant, never a replay or a 202.
export class ChatComputerInput {
  private readonly rooms = new Map<string, Input>();
  private readonly streams = new Map<string, Transport>();
  private sequence = 0;

  nextOrder() {
    return ++this.sequence;
  }

  clear() {
    for (const input of this.rooms.values()) retire(input);
    this.rooms.clear();
    this.streams.clear();
  }

  signal(key: string) {
    let input = this.rooms.get(key);
    if (!input) {
      // The tool bridge may reach the host before the first stream observation.
      input = { controller: new AbortController() };
      this.rooms.set(key, input);
    }
    return input.controller.signal;
  }

  stopReader(key: string, sender: string) {
    const input = this.rooms.get(key);
    if (!input?.grant || input.transport?.sender !== sender) return false;
    retire(input);
    return true;
  }

  stop(key: string, encodedStream: string) {
    const input = this.rooms.get(key);
    const stream = input?.transport;
    if (!input || !stream?.id || encodeURIComponent(stream.id) !== encodedStream) return false;
    retire(input);
    // Heart can stop only the entire transport. Keep listening for other rooms.
    return !stream.shared;
  }

  private bind(connection: Connection, stream: Transport, scene: unknown, grant?: AbortController) {
    if (typeof scene !== 'string' || !scene || scene.length > 256) return;
    if (scene !== stream.owner) stream.shared = true;
    const key = sceneKey(connection, scene);
    const current = this.rooms.get(key);
    if (current?.transport === stream) return;
    if (current?.transport && current.transport.order > stream.order) {
      grant?.abort();
      return;
    }
    if (current?.transport) retire(current);
    const controller = current && !current.transport ? current.controller : new AbortController();
    this.rooms.set(key, { transport: stream, controller, grant });
  }

  private identify(connection: Connection, stream: Transport, id: string) {
    stream.id = id;
    // Repeated polls retain the original order, including a delayed observation
    // of an already displaced stream. Connection changes clear the registry.
    this.streams.set(sceneKey(connection, id), stream);
    if (this.streams.size > 64) this.streams.delete(this.streams.keys().next().value!);
  }

  live(
    connection: Connection,
    order: number,
    sceneId: string,
    send: { computer: AbortController; sender: string | null },
  ) {
    let stream: Transport = { order, owner: sceneId, sender: send.sender, shared: false };
    this.bind(connection, stream, sceneId, send.computer);
    const decoder = new ChatEventDecoder();
    return (chunk?: Uint8Array) => {
      if (!chunk) return;
      for (const { event, data } of decoder.push(chunk)) {
        if (event !== 'meta' && !PROGRESS_EVENTS.has(event)) continue;
        const frame = parse(data);
        if (
          event === 'meta' &&
          typeof frame?.stream_id === 'string' &&
          frame.stream_id &&
          frame.stream_id !== stream.id
        ) {
          if (stream.id) {
            // The same reader can switch streams. A displaced reader cannot reclaim this room.
            if (this.rooms.get(sceneKey(connection, sceneId))?.transport !== stream) return;
            stream = { order: this.nextOrder(), owner: sceneId, shared: false };
            this.bind(connection, stream, sceneId);
          }
          this.identify(connection, stream, frame.stream_id);
        }
        if (frame?.scene_id !== undefined) this.bind(connection, stream, frame.scene_id);
      }
    };
  }

  replay(connection: Connection, order: number, sender: string | null) {
    const decoder = new TextDecoder();
    let body = '';
    return (chunk?: Uint8Array) => {
      body += decoder.decode(chunk, { stream: !!chunk });
      if (chunk) return;
      const active = parse(body);
      if (active?.finished !== false || typeof active.stream_id !== 'string' || !active.stream_id)
        return;
      const id = active.stream_id;
      let stream = this.streams.get(sceneKey(connection, id));
      if (!stream) {
        const owner = typeof active.scene_id === 'string' ? active.scene_id : undefined;
        // Only the same reader's own probe can identify it ahead of SSE. An
        // independent recovery in another window must not inherit its sender.
        const reader =
          sender && owner ? this.rooms.get(sceneKey(connection, owner))?.transport : undefined;
        stream =
          reader && reader.sender === sender && reader.owner === owner && !reader.id
            ? reader
            : { order, owner, shared: !owner };
        this.identify(connection, stream, id);
      }
      this.bind(connection, stream, active.scene_id);
      if (Array.isArray(active.events))
        for (const item of active.events)
          if (item?.event === 'meta' || PROGRESS_EVENTS.has(item?.event))
            this.bind(connection, stream, item.data?.scene_id);
    };
  }
}
