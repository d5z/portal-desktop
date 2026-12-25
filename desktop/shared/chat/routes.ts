import { llmMethods } from '../llm';

export const chatRoutes: Record<string, readonly string[]> = {
  '/health': ['GET'],
  '/api/status': ['GET'],
  '/api/history': ['GET'],
  '/api/stream/active': ['GET'],
  '/api/chat/stream': ['POST'],
  '/api/stop': ['POST'],
  ...llmMethods,
};
