// Optional offline check against a trusted checkout. Compile the Portal driver
// and the reference XCTest cases in a temporary package, without an app or CLI.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cp, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { requirePortalSource } from '../../scripts/portal-source.mjs';

if (process.platform !== 'darwin') {
  console.log('SKIP: the native Swift comparison requires macOS.');
  process.exit(0);
}
const reference = process.env.COMPUTER_REFERENCE_ROOT;
assert.ok(reference, 'Set COMPUTER_REFERENCE_ROOT to the local reference source checkout.');
const suites = path.resolve(reference, 'native/computer-use-macos/Tests/OrcaComputerUseMacOSTests');
// These exercise the original socket agent. Being authenticates a direct child
// instead, covered by portal-computer.test.ts and portal-computer-standalone.mjs.
const hostOnly = new Set([
  'AgentConnectionRequestLoopTests.swift',
  'AgentPeerSigningPolicyTests.swift',
  'AuthenticatedConnectionHangupMonitorTests.swift',
]);
const files = (await readdir(suites)).filter(file => file.endsWith('.swift') && !hostOnly.has(file));
assert.equal(files.length, 9, 'Reference XCTest inventory changed. Review new or missing suites.');
const root = await mkdtemp(path.join(os.tmpdir(), 'portal-native-parity-'));
try {
  const tests = path.join(root, 'Tests/PortalMacTests');
  const source = path.join(await requirePortalSource(), 'portal/src/computer/macos');
  await cp(source, path.join(root, 'Sources/PortalMac'), { recursive: true });
  await mkdir(tests, { recursive: true });
  await writeFile(path.join(root, 'Package.swift'), `// swift-tools-version: 5.9
import PackageDescription
let package = Package(name: "PortalMac", platforms: [.macOS("13.4")], targets: [
    .target(name: "PortalMac"),
    .testTarget(name: "PortalMacTests", dependencies: ["PortalMac"])
])
`);
  await writeFile(path.join(tests, 'Aliases.swift'), `@testable import PortalMac
typealias ActionArgumentValidationError = InputError
typealias BackgroundInputTransport = WindowInput
typealias KeyMap = KeyboardLayout
typealias SnapshotRenderHeuristics = ControlPresentation
typealias SnapshotRenderNode = ControlDescription
`);
  for (const file of files) {
    const raw = await readFile(path.join(suites, file), 'utf8');
    await writeFile(path.join(tests, file), raw.replace('@testable import OrcaComputerUseMacOSCore', '@testable import PortalMac'));
  }
  execFileSync('/usr/bin/xcrun', ['swift', 'test'], { cwd: root, stdio: 'inherit', timeout: 120_000 });
} finally {
  await rm(root, { recursive: true, force: true });
}
