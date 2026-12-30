import assert from 'node:assert/strict';
import { waitForChatReady } from '../support/desktop.mjs';

// Run with node tests/chat/chat-sessions-electron.mjs --history-stop.
export async function checkHistoryStop(application, page) {
  const chat = page.locator('#chat-frame');
  const question = '并发核对停止请求';
  const streamId = 'fixture/停止 1';
  const target = await page.evaluate(() => ({
    scene: window.fixtureApp.snapshot.chatScene.scene_id,
    endpoint: window.fixtureApp.snapshot.settings.endpoint,
  }));
  const sent = page.waitForResponse((r) =>
    r.url().endsWith('/api/chat/stream') && r.request().method() === 'POST');
  await chat.locator('#input').fill(question);
  await chat.locator('#send-btn').click();
  assert.equal((await sent).status(), 200);
  const before = await application.evaluate((_, { scene, endpoint, streamId }) => {
    const f = globalThis.fixture;
    const stream = f.streams.get(scene);
    const input = f.proxy.computerInput(endpoint, scene);
    const grant = f.proxy.computerTurn(endpoint, scene);
    f.stops = [];
    f.onStop = async (init) => {
      // Snapshot revocation at the upstream boundary, before returning any receipt.
      f.stops.push({
        method: init.method,
        inputStopped: input.aborted,
        grantStopped: grant.aborted,
        localHeaders: [...init.headers.keys()].filter((name) => name.startsWith('x-portal-')),
        body: await new Response(init.body).json(),
      });
      return new Response(null, { status: f.stops.length === 1 ? 202 : 204 });
    };
    f.emitStopCase = (event, data) => {
      const body = JSON.stringify({ ...data, scene_id: scene });
      stream.enqueue(new TextEncoder().encode(`event: ${event}\ndata: ${body}\n\n`));
    };
    f.emitStopCase('meta', { stream_id: streamId });
    f.emitStopCase('reasoning', { text: '正在检查停止状态' });
    f.emitStopCase('content_block_delta', { delta: { text: '核对中' } });
    return [input.aborted, grant.aborted];
  }, { ...target, streamId });
  assert.deepEqual(before, [false, false]);
  await chat.getByText('核对中', { exact: true }).waitFor();
  const sender = (await sent).request().headers()['x-portal-chat-send'];
  assert.match(sender, /^[0-9a-f-]{36}$/);
  const stop = async (label, status) => {
    const receipt = page.waitForResponse((r) =>
      r.url().endsWith('/api/stop') && r.request().method() === 'POST');
    await chat.getByRole('button', { name: label, exact: true }).click();
    assert.equal((await receipt).status(), status);
  };
  await stop('停止处理', 202);
  const notice = chat.getByRole('alert').filter({ hasText: '停止请求尚未确认' });
  await notice.waitFor();
  const stopped = chat.locator('.run-activity[data-outcome="stopped"]');
  assert.equal(await stopped.count(), 0);
  await application.evaluate(() => {
    globalThis.fixture.emitStopCase('content_block_delta', { delta: { text: '，仍在接收' } });
  });
  await chat.getByText('核对中，仍在接收', { exact: true }).waitFor();
  await stop('再次停止', 204);
  await page.waitForFunction(scene => window.fixtureApp.chatSceneStatuses.live[scene] === 'stopped', target.scene);
  await stopped.waitFor();
  await notice.waitFor({ state: 'detached' });
  await chat.locator('#send-btn.stop').waitFor({ state: 'hidden' });
  const terminal = await application.evaluate(() => globalThis.fixture.lastActivity);
  assert.equal(terminal.endpoint, target.endpoint);
  assert.equal(terminal.activity[target.scene], 'stopped');
  assert.equal(terminal.sends[target.scene], sender);

  await page.reload();
  await waitForChatReady(page);
  await chat.locator('#messages[aria-busy="false"]').waitFor();
  const trace = await application.evaluate(() => ({
    posts: globalThis.fixture.requests.map(({ message, scene_id }) => [message, scene_id]),
    stops: globalThis.fixture.stops,
  }));
  const expected = {
    method: 'POST',
    inputStopped: true,
    grantStopped: true,
    localHeaders: [],
    body: { stream_id: streamId },
  };
  assert.deepEqual(trace.stops, [expected, expected]);
  assert.deepEqual(trace.posts, [[question, target.scene]]);
  console.log('PASS Desktop stop revokes local input before 202, confirms on 204, IPC sender matched, no resend', JSON.stringify(trace));
}
