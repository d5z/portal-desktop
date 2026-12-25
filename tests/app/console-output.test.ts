import { PassThrough } from 'node:stream';
import { expect, it, vi } from 'vitest';
import { watchConsoleOutput } from '../../desktop/main/app/console-output';

it.each(['EIO', 'EPIPE'])('reports a disconnected console once for repeated %s writes', (code) => {
  const stream = new PassThrough();
  const report = vi.fn();
  watchConsoleOutput(stream, report);
  const error = Object.assign(new Error('write failed'), { code, syscall: 'write' });
  stream.emit('error', error);
  stream.emit('error', error);
  expect(report).toHaveBeenCalledExactlyOnceWith(code);
});

it('keeps unrelated output errors visible', () => {
  const stream = new PassThrough();
  const report = vi.fn();
  watchConsoleOutput(stream, report);
  for (const [code, syscall] of [['EIO', 'read'], ['ENOSPC', 'write']]) {
    const error = Object.assign(new Error('unexpected'), { code, syscall });
    expect(() => stream.emit('error', error)).toThrow(error);
  }
  expect(report).not.toHaveBeenCalled();
});
