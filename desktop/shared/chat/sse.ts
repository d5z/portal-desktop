import { createParser } from 'eventsource-parser';

export interface StreamEvent {
  event: string;
  data: string;
}

/** One decoder per response. Incomplete frames are discarded with the reader. */
export class ChatEventDecoder {
  private readonly decoder = new TextDecoder();
  private events: StreamEvent[] = [];
  private readonly parser = createParser({
    onEvent: ({ event, data }) => this.events.push({ event: event || 'message', data }),
  });
  private afterCR = false;

  push(bytes: Uint8Array): StreamEvent[] {
    let text = this.decoder.decode(bytes, { stream: true });
    if (!text) return [];
    // Heart can end on a bare CR. Complete it now and consume a split LF once.
    if (this.afterCR && text.startsWith('\n')) text = text.slice(1);
    this.afterCR = text.endsWith('\r');
    this.parser.feed(this.afterCR ? text + '\n' : text);
    const events = this.events;
    this.events = [];
    return events;
  }
}

// Heartbeats and usage counters never extend a reply deadline.
export const PROGRESS_EVENTS = new Set([
  'content_block_delta',
  'thinking',
  'reasoning',
  'tool_use',
  'tool_result',
  'message_stop',
  'error',
]);
