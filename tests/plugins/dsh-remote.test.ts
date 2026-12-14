import { Context } from '@deepseek-ai/cordis';
import { describe, expect, it, vi } from 'vitest';
import { LocalRemote } from '../../desktop/renderer/plugins/dsh/remote';

const descriptor = (method: string) => ({ id: method, namespace: 'shared', service: 'host', method, invocation: { kind: 'direct' }, parameters: [], result: { mode: 'src-json' } } as const);
describe('Remote contribution lifetimes', () => {
  it('owns shared namespaces independently of the first contributing fiber', async () => {
    const ctx = new Context(); new LocalRemote(ctx);
    const a = ctx.plugin({ name: 'remote-a', inject: ['remote'], async apply(scope) {
      await scope.get('remote')!.$mount({ descriptors: [descriptor('first')] });
    } });
    await a.await();
    const b = ctx.plugin({ name: 'remote-b', inject: ['remote'], async apply(scope) {
      await scope.get('remote')!.$mount({ descriptors: [descriptor('second')] });
    } });
    await b.await(); await a.dispose();
    expect(Object.keys(ctx.get('remote.shared') as object)).toEqual(['second']);
    await b.dispose(); expect(ctx.get('remote.shared')).toBeUndefined();
  });
  it('keeps peer methods available when a contribution is removed and can remount it', async () => {
    const ctx = new Context(), remote = new LocalRemote(ctx);
    const call = vi.spyOn(remote, 'call').mockResolvedValue({ ok: true, value: 7 });
    const first = await remote.$mount({ descriptors: [descriptor('first')] });
    const second = await remote.$mount({ descriptors: [descriptor('second')] });
    const face = ctx.get('remote.shared') as Record<string, () => Promise<unknown>>;
    expect(Object.keys(face).sort()).toEqual(['first', 'second']);
    const stale = face.first;
    first(); first();
    expect(face.first).toBeUndefined();
    await expect(stale()).rejects.toThrow('已卸载');
    await expect(face.second()).resolves.toEqual({ ok: true, value: 7 });
    expect(call).toHaveBeenCalledTimes(1);
    const again = await remote.$mount({ descriptors: [descriptor('first')] });
    second();
    expect(ctx.get('remote.shared')).toBe(face);
    expect(Object.keys(face)).toEqual(['first']);
    again();
    expect(ctx.get('remote.shared')).toBeUndefined();
  });
  it('rejects collisions transactionally without removing existing methods', async () => {
    const ctx = new Context(), remote = new LocalRemote(ctx);
    const release = await remote.$mount({ descriptors: [descriptor('first')] });
    await expect(remote.$mount({ descriptors: [descriptor('second'), descriptor('first')] })).rejects.toThrow('冲突');
    expect(Object.keys(ctx.get('remote.shared') as object)).toEqual(['first']);
    release();
  });
  it('checks strict parameters before either transport and validates successful unary replies', async () => {
    const ctx = new Context(), remote = new LocalRemote(ctx);
    const codec = {
      mode: 'strict', typeSymbol: 'number',
      create: () => ({parse(value: unknown) {
        if (typeof value !== 'number') throw new TypeError('number expected');
        return value;
      }}),
    } as const;
    const parameters = [{name: 'id', wire: 'id', source: 'json', codec}] as const;
    const release = await remote.$mount({descriptors: [
      {...descriptor('read'), parameters, result: codec},
      {...descriptor('watch'), parameters, result: codec, mode:'stream'},
    ]});
    const face = ctx.get('remote.shared') as {read(value: unknown): Promise<unknown>; watch(value: unknown): unknown};
    const call = vi.spyOn(remote, 'call').mockResolvedValue({ok:true, value:'invalid'});
    const stream = vi.spyOn(remote, 'stream');
    await expect(face.read('invalid')).rejects.toThrow('number expected');
    expect(() => face.watch('invalid')).toThrow('number expected');
    expect(call).not.toHaveBeenCalled();
    expect(stream).not.toHaveBeenCalled();
    await expect(face.read(1)).rejects.toThrow('number expected');
    expect(call).toHaveBeenCalledOnce();
    release();
  });
  it('aborts pending calls on unmount', async () => {
    const ctx = new Context(), remote = new LocalRemote(ctx);
    let pendingSignal: AbortSignal | undefined;
    vi.spyOn(remote, 'call').mockImplementation(async (_service, _method, _args, signal) => {
      pendingSignal = signal;
      return new Promise((_resolve, reject) => signal!.addEventListener('abort', () => reject(new Error('aborted')), { once: true }));
    });
    const release = await remote.$mount({ descriptors: [descriptor('first')] });
    const request = (ctx.get('remote.shared') as {first: () => Promise<unknown>}).first();
    const rejected = expect(request).rejects.toThrow('aborted');
    release(); await rejected;
    expect(pendingSignal?.aborted).toBe(true);
  });
});
