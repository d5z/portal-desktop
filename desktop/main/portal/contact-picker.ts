import type { BrowserWindow } from 'electron';
import { MAX_ATTACHMENT_BYTES } from '../../shared/files/attachments';
import { nativeResource } from '../app/resources';

async function pick(photo: boolean, owner: BrowserWindow | null | undefined, signal: AbortSignal) {
  signal.throwIfAborted();
  if (!owner?.isFocused()) throw new Error();
  const picker = require(nativeResource('macos-contact.node'));
  const handle = owner.getNativeWindowHandle();
  const pending: Promise<string | Uint8Array | undefined> = photo
    ? picker.photo(handle, MAX_ATTACHMENT_BYTES)
    : picker.pick(handle);
  const close = () => picker.close();
  signal.addEventListener('abort', close, { once: true });
  try {
    const value = await pending;
    signal.throwIfAborted();
    return value;
  } finally {
    signal.removeEventListener('abort', close);
  }
}
export async function pickContactEmail(
  owner: BrowserWindow | null | undefined,
  signal: AbortSignal,
) {
  const address = await pick(false, owner, signal);
  if (typeof address !== 'string' && address !== undefined) throw new Error();
  if (address !== undefined && !/^[^\s@,;<>\p{Cc}]+@[^\s@,;<>\p{Cc}]+$/u.test(address))
    throw new Error();
  return address;
}
export async function pickPhoto(owner: BrowserWindow | null | undefined, signal: AbortSignal) {
  const image = await pick(true, owner, signal);
  if (image === undefined) return;
  if (!(image instanceof Uint8Array) || !image.length || image.length > MAX_ATTACHMENT_BYTES)
    throw new Error();
  return {
    name: 'photo-' + Date.now() + '.jpg',
    mime: 'image/jpeg',
    bytes: Uint8Array.from(image),
  };
}
