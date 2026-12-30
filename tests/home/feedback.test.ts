import { readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { HomeClient } from '../../desktop/main/home/client';
import { HomeFeedback, type FeedbackLogCollector } from '../../desktop/main/home/feedback';
import { ConnectorNetwork } from '../../desktop/main/home/network';
import { HomeError } from '../../desktop/main/home/protocol';
import {
  FeedbackSubmission,
  feedbackInputError,
  type FeedbackInput,
} from '../../desktop/renderer/home/services/feedback';
import {
  feedbackFileLimit,
  feedbackLogArchive,
  feedbackTickets,
  feedbackUploads,
  recoveryEmail,
} from '../../desktop/shared/home/feedback';
import {
  feedbackCardKey,
  feedbackSubmitted,
} from '../../desktop/renderer/shared/services/feedback-status';
import { accountMethod } from '../../desktop/shared/home/onboarding';

vi.hoisted(() => {
  vi.stubGlobal('PORTAL_DESKTOP_HOME_DEV', true);
});
afterEach(() => vi.restoreAllMocks());

const id = '33333333-3333-4333-8333-333333333333';
const base = feedbackUploads + '/' + id;
const ticket = { feedback_id: crypto.randomUUID(), ticket_no: 'FB-1' };
const input: FeedbackInput = {
  source: 'client_entry',
  description: 'Issue',
  email: 'qa@example.com',
  category: '',
  images: [],
  includeLog: false,
};
const image = new File(['abcdefg'], 'test.png', { type: 'image/png' });
function signed(n: number) {
  return {
    part_number: n,
    method: 'PUT',
    url: 'https://test.oss-cn-shanghai.aliyuncs.com/' + n + '?signature=private',
    headers: { 'x-oss-forbid-overwrite': 'true' },
    expires_at: new Date(Date.now() + 60000).toISOString(),
  };
}
function fixture(
  request: (path: string, init: RequestInit) => Promise<Response>,
  put = vi.fn<typeof fetch>(),
  collectLogs?: FeedbackLogCollector,
) {
  const network = new ConnectorNetwork(() => 'beings://desktop/');
  const feedback = new HomeFeedback(put);
  network.account = (req) =>
    feedback.handle(req, { request } as unknown as HomeClient, collectLogs);
  const api = {
    home: { connectorResources: { access: async () => network.key } },
    platform: 'darwin',
    feedbackContext: async () => ({ version: '1', arch: 'arm64', osVersion: 'test' }),
  };
  vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
    const req = new Request(url, init);
    expect(req.headers.get('X-Home-Context')).toBe('1:1');
    const response = await network.handle(req);
    if (req.method === 'POST')
      expect(await response.clone().text()).not.toContain('signature=private');
    return response;
  });
  const submit = new FeedbackSubmission(api, '1:1');
  const send = (route: string, method: string, headers: Record<string, string> = {}) =>
    network.handle(
      new Request('beings://desktop' + route, {
        method,
        headers: {
          'X-Connector-Access': network.key,
          'Content-Type': 'application/json; charset=utf-8',
          'Idempotency-Key': 'test-key',
          ...headers,
        },
        body: method === 'POST' ? '{"x": 1}' : undefined,
      }),
    );
  return { feedback, submit, send, put };
}
describe('DEV feedback', () => {
  it('keeps log collection local and accepts only the fixed authorized route', async () => {
    const request = vi.fn();
    const collect = vi.fn();
    const { send } = fixture(request, undefined, collect);
    expect(
      (await send(feedbackLogArchive, 'OPTIONS')).headers.get('Access-Control-Allow-Methods'),
    ).toBe('GET');
    expect((await send(feedbackLogArchive, 'POST')).status).toBe(405);
    expect((await send(feedbackLogArchive, 'GET', { 'X-Connector-Access': 'bad' })).status).toBe(
      403,
    );
    expect((await send(feedbackLogArchive + '?path=x', 'GET')).status).toBe(400);
    expect(collect).not.toHaveBeenCalled();
    expect(request).not.toHaveBeenCalled();
  });
  it.each(['cancel', 'session change'])(
    'discards a pending archive on %s before any upload',
    async (mode) => {
      const request = vi.fn();
      let folder = '';
      let started!: () => void;
      const ready = new Promise<void>((resolve) => {
        started = resolve;
      });
      const { submit, feedback, put } = fixture(request, undefined, async (destination, signal) => {
        folder = destination;
        await writeFile(path.join(destination, 'partial.zip'), 'fixture');
        started();
        return new Promise<string>((_, reject) =>
          signal.addEventListener('abort', () => reject(signal.reason), { once: true }),
        );
      });
      const submitting = submit.submit({ ...input, includeLog: true }, vi.fn());
      await ready;
      if (mode === 'cancel') submit.cancel();
      else feedback.reset();
      await expect(submitting).rejects.toThrow();
      await expect(readdir(folder)).rejects.toMatchObject({ code: 'ENOENT' });
      expect(request).not.toHaveBeenCalled();
      expect(put).not.toHaveBeenCalled();
    },
  );
  it('only reads the verified recovery address and never changes the account', async () => {
    const verified = { email: 'bound@example.com', verified_time: '2026-12-01T00:00:00Z' };
    const request = vi.fn(async () => Response.json(verified));
    const { submit, send } = fixture(request);
    expect(recoveryEmail).toBe('/v1/me/recovery-email');
    expect((await send(recoveryEmail, 'OPTIONS')).headers.get('Access-Control-Allow-Methods')).toBe(
      'GET',
    );
    expect((await send(recoveryEmail, 'POST')).status).toBe(405);
    expect((await send(recoveryEmail + '?account=another', 'GET')).status).toBe(400);
    expect(request).not.toHaveBeenCalled();
    const signal = new AbortController().signal;
    await expect(submit.verifiedEmail(signal)).resolves.toBe(verified.email);
    expect(request).toHaveBeenCalledWith(
      recoveryEmail,
      expect.objectContaining({ method: 'GET', body: undefined, headers: {} }),
      expect.any(Function),
    );
    for (const data of [
      { email: null, verified_time: null },
      { ...verified, verified_time: null },
      { ...verified, email: 'invalid' },
    ]) {
      request.mockResolvedValueOnce(Response.json(data));
      await expect(submit.verifiedEmail(signal)).resolves.toBeUndefined();
    }
  });
  it('rejects incomplete drafts and invalid or excessive attachments before reserving anything', () => {
    expect(feedbackInputError(input)).toBeUndefined();
    for (const email of ['', 'x', 'x@', 'a@b', 'a b@test.org'])
      expect(feedbackInputError({ ...input, email })).toBe('invalid');
    expect(feedbackInputError({ ...input, description: '  ' })).toBe('invalid');
    expect(feedbackInputError({ ...input, images: [new File(['x'], 'x.txt')] })).toBe(
      'invalidFile',
    );
    expect(
      feedbackInputError({
        ...input,
        images: Array(5).fill(image),
        screenshot: image,
        includeLog: true,
      }),
    ).toBeUndefined();
    expect(feedbackInputError({ ...input, images: Array(6).fill(image) })).toBe('imageLimit');
    const large = { type: image.type, size: feedbackFileLimit } as File;
    expect(feedbackInputError({ ...input, images: [large, large, image] })).toBe('limit');
    expect(feedbackInputError({ ...input, images: [large, large], screenshot: image })).toBe(
      'limit',
    );
  });
  it('refuses a sixth user image before any upload, even without a window screenshot', async () => {
    const request = vi.fn();
    const { submit } = fixture(request);
    await expect(
      submit.submit({ ...input, images: Array(6).fill(image) }, vi.fn()),
    ).rejects.toThrow();
    expect(request).not.toHaveBeenCalled();
  });
  it('limits preflight and requests to authenticated desktop routes and preserves upstream errors', async () => {
    const request = vi.fn(async () => {
      throw new HomeError(
        422,
        'invalid_feedback_email',
        new Response('original error', {
          status: 422,
          headers: { 'Content-Type': 'text/plain; charset=utf-8' },
        }),
      );
    });
    const { send } = fixture(request);
    expect(accountMethod(feedbackTickets + '/' + id)).toBe('GET');
    expect(accountMethod(base + '/content')).toBe('PUT');
    for (const route of [
      base,
      base + '/parts/extra',
      feedbackUploads + '/other/parts',
      '/v1/support/feedbacks',
    ])
      expect(accountMethod(route)).toBeUndefined();
    expect(
      (await send(feedbackTickets, 'OPTIONS')).headers.get('Access-Control-Allow-Methods'),
    ).toBe('POST');
    expect((await send(feedbackTickets, 'POST', { Origin: 'https://example.org' })).status).toBe(
      403,
    );
    expect((await send(feedbackTickets, 'POST', { 'X-Connector-Access': 'bad' })).status).toBe(403);
    expect((await send(feedbackTickets, 'POST', { 'Idempotency-Key': 'invalid key' })).status).toBe(
      400,
    );
    expect((await send(feedbackTickets, 'GET')).status).toBe(405);
    expect((await send(feedbackTickets + '?url=unknown', 'POST')).status).toBe(400);
    expect(request).not.toHaveBeenCalled();
    const result = await send(feedbackTickets, 'POST');
    expect(request).toHaveBeenCalledWith(
      feedbackTickets,
      expect.objectContaining({
        body: '{"x": 1}',
        headers: {
          'Content-Type': 'application/json; charset=utf-8',
          'Idempotency-Key': 'test-key',
        },
      }),
      expect.any(Function),
    );
    expect(result.status).toBe(422);
    expect(result.headers.get('Content-Type')).toBe('text/plain; charset=utf-8');
    expect(await result.text()).toBe('original error');
  });
  it('invalidates storage grants on account change and refuses untrusted destinations', async () => {
    let upload = signed(1);
    const { send, feedback, put } = fixture(async () =>
      Response.json({ file_id: id, upload_mode: 'single_put', upload }),
    );
    const response = await send(feedbackUploads, 'POST');
    const data = await response.json();
    expect(data.path).toMatch(/\/content$/);
    expect(data.upload).toBeUndefined();
    feedback.reset();
    expect((await send(data.path, 'PUT')).status).toBe(403);
    upload = { ...upload, url: 'https://example.org/bucket' };
    expect((await send(feedbackUploads, 'POST')).status).toBe(502);
    expect(put).not.toHaveBeenCalled();
  });
  it('reuses successful parts, renews an expired part and commits ordered ETags without leaking authorization', async () => {
    const attempts: number[][] = [];
    let slots = 0;
    const put = vi.fn<typeof fetch>(async (url, init) => {
      const n = Number(new URL(String(url)).pathname.slice(1));
      expect(init?.credentials).toBe('omit');
      expect([...new Headers(init?.headers).keys()]).toEqual(['x-oss-forbid-overwrite']);
      expect(await (init?.body as Blob).text()).toBe(['abc', 'def', 'g'][n - 1]);
      if (n === 3 && attempts.length === 1) return new Response(null, { status: 403 });
      return new Response(null, { headers: { ETag: '"part-' + n + '"' } });
    });
    const { submit } = fixture(async (path, init) => {
      const body = JSON.parse(String(init.body));
      if (path === feedbackUploads) {
        slots++;
        return Response.json({
          file_id: id,
          upload_mode: 'multipart',
          multipart: { part_count: 3, part_size_bytes: 3 },
        });
      }
      if (path === base + '/parts') {
        attempts.push(body.part_numbers);
        return Response.json({ file_id: id, parts: body.part_numbers.map(signed) });
      }
      if (path === base + '/complete') {
        expect(body.parts).toEqual(
          [1, 2, 3].map((part_number) => ({ part_number, etag: '"part-' + part_number + '"' })),
        );
        return Response.json({ file_id: id, status: 'uploaded', size_bytes: image.size });
      }
      expect(path).toBe(feedbackTickets);
      expect(body.attachment_ids).toEqual([id]);
      return Response.json(ticket, { status: 201 });
    }, put);
    const draft = { ...input, images: [image] };
    await expect(submit.submit(draft, vi.fn())).rejects.toThrow();
    await expect(submit.submit(draft, vi.fn())).resolves.toBeUndefined();
    expect(slots).toBe(1);
    expect(attempts).toEqual([[1, 2, 3], [3]]);
  });
  it('keeps the ticket key across an ambiguous failure even after editing the same form', async () => {
    const keys: string[] = [];
    const { submit } = fixture(async (_, init) => {
      keys.push(new Headers(init.headers).get('Idempotency-Key')!);
      return new Response(null, { status: 503 });
    });
    for (const description of ['one', 'one', 'two'])
      await expect(submit.submit({ ...input, description }, vi.fn())).rejects.toThrow();
    expect(keys[0]).toBeTruthy();
    expect(keys[1]).toBe(keys[0]);
    expect(keys[2]).toBe(keys[1]);
  });
  it('scopes submitted cards by owner, Being, epoch, scene and durable sequence', () => {
    const key = feedbackCardKey('owner', 'being', 'epoch', 'main', 7);
    expect(key).toBeTruthy();
    expect(feedbackCardKey('owner', 'being', 'epoch', 'main', undefined)).toBeUndefined();
    expect(feedbackCardKey('other', 'being', 'epoch', 'main', 7)).not.toBe(key);
    expect(feedbackCardKey('owner', 'other', 'epoch', 'main', 7)).not.toBe(key);
    expect(feedbackCardKey('owner', 'being', 'other', 'main', 7)).not.toBe(key);
    expect(feedbackCardKey('owner', 'being', 'epoch', 'other', 7)).not.toBe(key);
    expect(feedbackCardKey('owner', 'being', 'epoch', 'main', 8)).not.toBe(key);
  });
  it('keeps edited cards open on conflict and accepts a confirmed replay', async () => {
    const keys: string[] = [];
    const key = feedbackCardKey('owner', 'being', 'epoch', 'main', 8)!;
    const request = async (_: string, init: RequestInit) => {
      keys.push(new Headers(init.headers).get('Idempotency-Key')!);
      if (keys.length === 1) throw new TypeError('lost response');
      if (keys.length === 3) return Response.json(ticket);
      return Response.json({ error: 'idempotency_conflict' }, { status: 409 });
    };
    await expect(fixture(request).submit.submit(input, vi.fn(), key)).rejects.toThrow();
    expect(feedbackSubmitted(key)).toBe(false);
    await expect(
      fixture(request).submit.submit({ ...input, description: 'edited' }, vi.fn(), key),
    ).rejects.toThrow();
    expect(feedbackSubmitted(key)).toBe(false);
    await fixture(request).submit.submit(input, vi.fn(), key);
    expect(feedbackSubmitted(key)).toBe(true);
    expect(keys).toHaveLength(3);
    expect(keys[2]).toBe(keys[0]);
    expect(keys[1]).toBe(keys[0]);
    expect(keys[0]).toMatch(/^feed\.v1\.[0-9a-f]{64}$/);
  });
  it('does not confirm upload or attachment errors', async () => {
    const key = feedbackCardKey('owner', 'being', 'epoch', 'main', 9)!;
    const { submit } = fixture(async (path) =>
      Response.json(
        {
          error:
            path === feedbackUploads ? 'idempotency_conflict' : 'feedback_attachment_unavailable',
        },
        { status: 409 },
      ),
    );
    await expect(submit.submit({ ...input, images: [image] }, vi.fn(), key)).rejects.toThrow();
    await expect(submit.submit(input, vi.fn(), key)).rejects.toThrow();
    expect(feedbackSubmitted(key)).toBe(false);
  });
  it('accepts a replay and posts only once even with overlapping submit calls', async () => {
    const key = feedbackCardKey('owner', 'being', 'epoch', 'main', 10)!;
    const request = vi.fn(async () => Response.json(ticket, { status: 200 }));
    const { submit } = fixture(request);
    const first = submit.submit(input, vi.fn(), key);
    await expect(submit.submit(input, vi.fn(), key)).rejects.toThrow();
    await first;
    await submit.submit(input, vi.fn(), key);
    expect(feedbackSubmitted(key)).toBe(true);
    expect(request).toHaveBeenCalledTimes(1);
  });
});
