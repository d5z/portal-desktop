import type { IncomingMessage, ServerResponse } from 'node:http';
export function createProxy(options?: {
  attachmentAPI?: (req: IncomingMessage, res: ServerResponse, url: URL) => Promise<void>;
  townOrigin?: string;
  loomEndpoint?: string;
  allowedOrigins?: string[];
}): (req: IncomingMessage, res: ServerResponse, next?: () => void) => Promise<void>;
