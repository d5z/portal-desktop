// Playwright serializes this function into the installed client's main process.
export function interceptRelease({ session, dialog }, input) {
  const fs = process.getBuiltinModule('fs');
  const api = `https://api.github.com/repos/${input.repository}/releases/`;
  const releases = `https://github.com/${input.repository}/releases/`;
  const base = `${releases}download/v${input.version}/`;
  const assets = [{ name: input.asset }];
  if (input.asset.endsWith('.zip')) assets.push({ name: input.asset.replace(/\.zip$/, '.dmg') });
  assets.push({ name: 'SHA256SUMS.txt' });
  session.defaultSession.protocol.handle('https', ({ url }) => {
    // All HTTPS requests stay local. Count only release traffic and never log raw URLs.
    const record = step => fs.appendFileSync(input.requests, step + '\n');
    const desktop = (input.channel === 'stable' ? 'https://api.meetbeing.cn' : 'https://beings.town') + '/api/v1/desktop';
    const entry = desktop + '/releases/v' + input.version + '/assets/fixture/download';
    if (url.startsWith(desktop + '/updates?')) {
      record('updates');
      return Response.json({ update_available: true, release: {
        tag: 'v' + input.version, version: input.version, channel: input.channel,
        artifact: { asset_id: 'fixture', platform: process.platform, arch: process.arch, kind: process.platform === 'darwin' ? 'archive' : 'installer', name: input.asset,
          download_url: entry, size: fs.statSync(input.file).size, sha256: input.sums.slice(0, 64) },
      } });
    }
    if (url === entry) {
      record('installer');
      return new Response(fs.readFileSync(input.file));
    }
    // Only the historical Windows baseline can still request a GitHub release.
    if (!url.startsWith(api) && !url.startsWith(releases)) return new Response('Local fixture only', { status: 404 });
    if (url === api + 'latest') {
      record('latest');
      return Response.json({ tag_name: 'v' + input.version, assets });
    }
    if (url === base + 'SHA256SUMS.txt') {
      record('checksums');
      return new Response(input.sums);
    }
    if (url === base + input.asset) {
      record('installer');
      return new Response(fs.readFileSync(input.file));
    }
    record('unexpected-release-request');
    return new Response('Unknown release request', { status: 404 });
  });
  dialog.showMessageBox = async (_window, options) => {
    if (!['客户端更新', '安装包已就绪'].includes(options.title)) throw new Error('Unexpected installer dialog: ' + options.title);
    return { response: 1, checkboxChecked: false };
  };
}
