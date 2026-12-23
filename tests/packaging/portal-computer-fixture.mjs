import { checkPortalCapabilities } from '../../scripts/portal-capabilities.mjs';
import { spawn, execFileSync } from 'node:child_process';
import { access, constants, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import os from 'node:os';
import path from 'node:path';

export async function requireComputerPortal() {
  const executable = path.resolve('resources/heart-portal');
  const hint = 'Run pnpm run build:portal to build resources/heart-portal with --desktop-computer.';
  await access(executable, constants.X_OK).catch((cause) => {
    throw new Error(hint, { cause });
  });
  checkPortalCapabilities(executable);
}

export async function withComputerFixture(run) {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'portal-computer-fixture-'));
  let fixture;
  try {
    const bundle = path.join(directory, 'Portal Computer Fixture.app');
    const executable = path.join(bundle, 'Contents/MacOS/fixture');
    await mkdir(path.dirname(executable), { recursive: true });
    await writeFile(
      path.join(bundle, 'Contents/Info.plist'),
      `<?xml version="1.0"?><plist version="1.0"><dict>
<key>CFBundleIdentifier</key><string>town.beings.portal-computer-fixture</string>
<key>CFBundleExecutable</key><string>fixture</string><key>CFBundleName</key><string>Portal Computer Fixture</string>
<key>CFBundlePackageType</key><string>APPL</string></dict></plist>`,
    );
    execFileSync(
      '/usr/bin/xcrun',
      [
        'swiftc',
        'tests/packaging/portal-computer-fixture.swift',
        '-framework',
        'AppKit',
        '-o',
        executable,
      ],
      { stdio: 'inherit', timeout: 60_000 },
    );
    execFileSync('/usr/bin/codesign', ['--force', '--sign', '-', bundle], { stdio: 'pipe' });
    fixture = spawn(executable, [], { stdio: 'pipe' });
    fixture.stderr.pipe(process.stderr);
    const lines = createInterface({ input: fixture.stdout });
    const [line] = await once(lines, 'line');
    lines.close();
    const target = JSON.parse(line);
    return await run(target, fixture);
  } finally {
    if (fixture && fixture.exitCode === null) {
      fixture.kill('SIGTERM');
      await once(fixture, 'exit');
    }
    await rm(directory, { recursive: true, force: true });
  }
}
