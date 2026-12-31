import { createReadStream } from 'node:fs';

// Mask before slicing so a clipped line cannot lose its sensitive prefix.
// Only the marker overlap and one flag need to survive a stream boundary.
const sensitive =
  /https?:\/\/|authorization|bearer |access_token|app_secret|signature=|credential=|password=|cookie:|x-oss-|x-amz-|token=/i;
function redactor() {
  let suffix = '';
  let hidden = false;
  return (block: string) => {
    const text = suffix + block;
    const prefix = suffix.length;
    suffix = text.slice(-24).split('\n').pop() ?? '';
    if (!hidden && !sensitive.test(text)) return block;
    const parts = text.split('\n');
    for (let i = 0; i < parts.length; ++i) {
      if (hidden || sensitive.test(parts[i])) {
        parts[i] = '*'.repeat(parts[i].length);
        hidden = i === parts.length - 1;
      }
    }
    return parts.join('\n').slice(prefix);
  };
}

function excerpt(value: string) {
  return Buffer.from(value).toString();
}

// Decode strictly across stream boundaries. Keep only bounded evidence, not a
// second in-memory copy of the file. Counts include the unquoted middle.
export async function scanAttachment(path: string, bytes: number, signal: AbortSignal) {
  const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
  let total = 0;
  let lines = 0;
  let errors = 0;
  let head = '';
  let tail = '';
  let overlap = '';
  let samples = '';
  let rawOverlap = '';
  const mask = redactor();
  let binary = false;
  for await (const block of createReadStream(path, { signal, end: bytes })) {
    total += block.length;
    if (total > bytes) throw new Error();
    if (binary) continue;
    let text: string;
    try {
      text = decoder.decode(block, { stream: true });
    } catch {
      binary = true;
      continue;
    }
    if (text.includes('\0')) {
      binary = true;
      continue;
    }
    const raw = rawOverlap + text;
    errors += raw.match(/error/gi)?.length ?? 0;
    rawOverlap = raw.slice(-4);
    text = mask(text);
    if (head.length < 4096) head = (head + text).slice(0, 4096);
    tail = (tail + text).slice(-3072);
    lines += text.match(/\n/g)?.length ?? 0;
    const current = overlap + text;
    for (const match of current.matchAll(/error/gi)) {
      if (samples.length < 3072) {
        const snippet = current.slice(Math.max(0, match.index - 96), match.index + 416);
        samples = (samples + snippet + '\n').slice(0, 3072);
      }
    }
    overlap = current.slice(-4);
  }
  if (!total || total !== bytes) throw new Error();
  try {
    decoder.decode();
  } catch {
    binary = true;
  }
  if (binary) return { format: 'binary', bytes };
  const truncated = Buffer.byteLength(head) < total;
  return {
    format: 'utf8',
    bytes,
    lines: lines + Number(!tail.endsWith('\n')),
    error_occurrences: errors,
    truncated,
    head: excerpt(head),
    ...(truncated ? { tail: excerpt(tail), error_samples: excerpt(samples) } : {}),
  };
}
