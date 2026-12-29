// Run with the matching Being Home checkout. The browser and desktop both
// import the resulting static artifact. Do not load an executable allowlist over HTTP.
import { readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
const args = process.argv.slice(2);
const root = args.find((arg) => arg !== '--check');
if (!root)
  throw new Error('Usage: node scripts/sync-feishu-cli-catalog.mjs <Beings-Town> [--check]');
const input = resolve(root, 'being-home-rs/src/domain/feishu_cli_catalog.json');
const dest = fileURLToPath(
  new URL('../desktop/shared/home/feishu-cli-catalog.json', import.meta.url),
);
const normalized = (s) => s.replaceAll('\r\n', '\n').trimEnd() + '\n';
const source = normalized(await readFile(input, 'utf8'));
const rows = Object.entries(JSON.parse(source));
for (const [command, entry] of rows) {
  if (
    !/^[a-z][a-z_]*\.(?:\+[\w-]+|[\w.]+)$/.test(command) ||
    Object.hasOwn(entry, 'confirm') ||
    ((entry.yes || entry.transfer) && !entry.write) ||
    (entry.transfer && (!['upload', 'download'].includes(entry.transfer) || !entry.file_arg)) ||
    !entry.label ||
    typeof entry.write !== 'boolean' ||
    Object.keys(entry.params).some((k) =>
      ['as', 'yes', 'file', 'output', 'output-dir', 'jq', 'dry-run', 'config'].includes(k),
    )
  )
    throw new Error('Unsafe schema for ' + command);
}
if (args.includes('--check')) {
  if (source !== normalized(await readFile(dest, 'utf8')))
    throw new Error('Regenerate the desktop Feishu CLI catalog');
} else await writeFile(dest, source);
console.log(
  rows.length + ' commands, ' + rows.filter(([, e]) => e.transfer).length + ' file transfers',
);
