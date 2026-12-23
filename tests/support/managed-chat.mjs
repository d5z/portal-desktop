import assert from 'node:assert/strict';

// Keep one real Desktop submission open while the local Relay fixture handles a step.
export function managedChat() {
  let pending;
  return {
    accepts(request) {
      return pending && request.method === 'POST' && request.url.includes('/api/chat/stream');
    },
    async receive(request, response) {
      let body = '';
      for await (const chunk of request) body += chunk;
      assert.equal(request.headers['x-portal-permission-plan'], undefined);
      const { scene_id, message, scene_meta } = JSON.parse(body);
      const submission = request.headers['x-portal-submission'];
      response.writeHead(200, { 'Content-Type': 'text/event-stream' });
      response.write(': active\n\n');
      pending({ scene_id, submission, response, message, scene_meta });
      // The response belongs to step() now. A second task may start while it is open.
      pending = undefined;
    },
    async step(page, message, run, permissions) {
      assert.equal(pending, undefined);
      const incoming = new Promise(resolve => { pending = resolve; });
      const send = page.evaluate(async ({ message, ticket }) => {
        const response = await fetch('beings://chat/api/chat/stream', {
          method: 'POST', body: JSON.stringify({ message }),
          headers: ticket ? { 'X-Portal-Permission-Plan': ticket } : {},
        });
        if (!response.ok) throw Error('Chat send failed: ' + response.status);
        await response.text();
        return response.headers.get('X-Portal-Permission-Plan');
      }, { message, ticket: permissions?.ticket });
      let stream;
      try {
        stream = await Promise.race([incoming, send]);
        assert(stream?.scene_id && stream.submission, 'Expected a registered Desktop submission');
        return await run({ scene_id: stream.scene_id, portal_submission: stream.submission, portal_step: 'tool' }, stream.message, stream.scene_meta);
      } finally {
        pending = undefined;
        stream?.response.end('event: message_stop\ndata: {}\n\n');
        if (stream) {
          const ticket = await send;
          if (permissions) permissions.ticket = ticket;
        }
      }
    },
  };
}
