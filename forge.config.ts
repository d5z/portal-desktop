import type { ForgeConfig } from '@electron-forge/shared-types';
import type { OsxSignOptions } from '@electron/packager';
import { VitePlugin } from '@electron-forge/plugin-vite';
import { MakerZIP } from '@electron-forge/maker-zip';
import { MakerDMG } from '@electron-forge/maker-dmg';
import { existsSync, realpathSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { ignoreMacSigningFile } from './scripts/mac-signing';
import { makeMacMigrationArchive } from './scripts/mac-migration';
import migration from './desktop/github-migration.json';
import { buildRelease, useLocalMacSigning } from './scripts/release-tag.mjs';
import { developmentElectron } from './scripts/development-electron';
import signing from './desktop/macos-signing.json';
import windowsInstaller from './desktop/windows-installer.json';
import { bundledPluginDirectories } from './desktop/main/plugins/bundled';
import { macDmgIdentifier, verifyMacSignature } from './desktop/main/updates/mac-signature';
import pkg from './package.json';
import electronChecksums from 'electron/checksums.json';
import { preparePortalComputer } from './scripts/prepare-portal-computer.mjs';

const binary = path.resolve('resources', process.platform === 'win32' ? 'heart-portal.exe' : 'heart-portal');
const macWindowModule = path.resolve('resources/macos-window.node');
const macContact = path.resolve('resources/macos-contact.node');
const macCalendar = path.resolve('resources/macos-calendar.node');
const skydive = process.platform === 'darwin' ? 'being-skydive.app' : 'being-skydive';
const extraResource = [
  binary,
  path.resolve('LICENSE'),
  path.resolve('NOTICE'),
  path.resolve('resources/HEART-PORTAL-LICENSE'),
  path.resolve('resources/HEART-PORTAL-NOTICE'),
  path.resolve('resources/portal-runtime'),
  path.resolve('resources/branding'),
  path.resolve('resources/runtime-bundle.json'),
  path.resolve('resources/node-bin'),
  ...bundledPluginDirectories(path.resolve('plugins')).values(),
];
if (process.platform === 'darwin') extraResource.push(macWindowModule, macCalendar, macContact);
if (['darwin', 'win32'].includes(process.platform)) extraResource.push(path.resolve('resources', skydive));
if (process.platform === 'win32') extraResource.push(path.resolve('resources', windowsInstaller.fileOperationsHelper), path.resolve('resources', windowsInstaller.desktopHelper));
if (['win32', 'linux'].includes(process.platform)) extraResource.push(path.resolve('resources/portal-computer'));
const rendererName = 'main_window';
const macLocalTest = process.platform === 'darwin' && useLocalMacSigning();
const macIdentity = macLocalTest ? '-' : signing.identity;
// Packager supports continueOnError at runtime but omits it from its public type.
const macSignOptions: OsxSignOptions & { continueOnError: false } = {
  identity: macIdentity,
  continueOnError: false,
  keychain: process.env.PORTAL_DESKTOP_MAC_KEYCHAIN,
  identityValidation: macIdentity !== '-',
  preAutoEntitlements: macIdentity !== '-',
  preEmbedProvisioningProfile: false,
  ignore: ignoreMacSigningFile,
  // Ad-hoc builds have no Team ID, so hardened library validation cannot match
  // Electron's framework to the app. This applies only to local/CI test builds.
  optionsForFile: (file) => {
    const options = macIdentity === '-' ? { timestamp: 'none', hardenedRuntime: false } : {};
    // Match osx-sign's outer bundle boundary. Child helpers keep their own profiles.
    if (!file.endsWith('.app') || file.includes('.app/')) return options;
    const defaults = require.resolve('@electron/osx-sign/entitlements/default.darwin.plist', {
      paths: [path.dirname(require.resolve('@electron/packager'))],
    });
    const profile = JSON.parse(execFileSync('plutil', ['-convert', 'json', '-o', '-', defaults], { encoding: 'utf8' }));
    if (Object.values(profile).some(value => value !== true)) throw new Error('Expected boolean Electron entitlements');
    profile['com.apple.security.personal-information.calendars'] = true;
    profile['com.apple.security.automation.apple-events'] = true;
    return { ...options, entitlements: Object.keys(profile) };
  },
};
const macUsage = {
  NSAppleEventsUsageDescription: 'Review the selected message or note before adding its plain text to a local draft. No attachments, changes or sending.',
  NSRemindersUsageDescription: 'Choose one list and date to add incomplete reminder titles and due times to a local draft.',
  NSRemindersFullAccessUsageDescription: 'Choose one list and date to add incomplete reminder titles and due times to a local draft. No reminders will be changed.',
  NSContactsUsageDescription: 'Choose one email address to add to a local draft.',
  NSCalendarsUsageDescription: 'Choose a calendar and a day to add event titles and times to a local chat draft.',
  NSCalendarsFullAccessUsageDescription: 'Choose a calendar and a day to add event titles and times to a local chat draft. No events will be changed.',
  NSMicrophoneUsageDescription: 'Record audio only when you start a recording for a chat draft.',
  NSCameraUsageDescription: 'Record silent video only when you start a recording for a chat draft.',
};
const config: ForgeConfig = {
  outDir: process.env.PORTAL_DESKTOP_PACKAGE_OUT || 'out',
  packagerConfig: {
    asar: true,
    // Verify cached archives against the pinned Electron package even when GitHub is offline.
    download: { checksums: electronChecksums },
    appCopyright: `Copyright 2026 ${pkg.author}`,
    win32metadata: { CompanyName: pkg.author },
    // Packager also derives macOS's display name from its executable name.
    executableName: process.platform === 'darwin' ? pkg.productName : windowsInstaller.executableName,
    appBundleId: signing.clientIdentifier,
    protocols: [{ name: pkg.productName, schemes: ['being-app'] }],
    ...(process.platform === 'darwin' ? {
      osxSign: macSignOptions,
      extendInfo: macUsage,
      // Match Heart Portal: Developer ID + hardened runtime + timestamp;
      // notarization is deliberately deferred, with no automatic submission.
    } : {}),
    icon: path.resolve('resources/branding/app'),
    extraResource,
  },
  hooks: {
    generateAssets: async () => {
      if (process.platform !== 'darwin') return;
      const nodeHeaders = path.resolve(path.dirname(realpathSync(process.execPath)), '../include/node');
      execFileSync('/usr/bin/xcrun', ['clang', '-arch', 'arm64', '-arch', 'x86_64',
        '-mmacosx-version-min=12.0', '-I', nodeHeaders, '-fobjc-arc', '-framework', 'AppKit', '-framework', 'CoreGraphics',
        '-framework', 'Carbon', '-framework', 'ApplicationServices', '-framework', 'ImageIO',
        '-weak_framework', 'ScreenCaptureKit', '-bundle', '-undefined', 'dynamic_lookup',
        'desktop/main/app/macos-window.m', 'desktop/main/computer/skydive-input.m',
        'desktop/main/computer/skydive-capture.m', '-o', macWindowModule,
      ], { stdio: 'inherit' });
      for (const [source, framework, output] of [
        ['desktop/main/portal/macos-contact.m', 'ContactsUI', macContact],
        ['desktop/main/portal/macos-calendar.m', 'EventKit', macCalendar],
      ]) execFileSync('/usr/bin/xcrun', ['clang', '-arch', 'arm64', '-arch', 'x86_64',
        '-mmacosx-version-min=12.0', '-I', nodeHeaders, '-fobjc-arc', '-framework', 'Foundation', '-framework', framework,
        ...(output === macContact ? ['-framework', 'Contacts', '-framework', 'AppKit', '-framework', 'PhotosUI', '-framework', 'UniformTypeIdentifiers', '-framework', 'ImageIO', '-framework', 'CoreGraphics'] : []),
        ...(output === macCalendar ? ['desktop/main/portal/macos-selection.m', '-framework', 'AppKit', '-framework', 'ScriptingBridge', '-framework', 'CoreServices'] : []),
        '-bundle', '-undefined', 'dynamic_lookup', source, '-o', output,
      ], { stdio: 'inherit' });
    },
    preStart: async () => {
      execFileSync(process.execPath, ['scripts/check-desktop-dependencies.mjs'], { stdio: 'inherit' });
    },
    prePackage: async () => {
      execFileSync(process.execPath, ['scripts/check-desktop-dependencies.mjs'], { stdio: 'inherit' });
      if (!existsSync(binary)) throw new Error('Portal binary missing. Run pnpm run build:portal first.');
      await preparePortalComputer();
      if (process.platform === 'darwin') execFileSync(process.execPath, ['scripts/sign-macos-runtime.mjs'], { stdio: 'inherit' });
    },
    postPackage: async (_forgeConfig, result) => {
      for (const output of result.outputPaths) {
        const resources = result.platform === 'darwin' ? path.join(output, `${pkg.productName}.app/Contents/Resources`) : path.join(output, 'resources');
        // Electron's built-in fs can read the finished ASAR without extracting it.
        execFileSync(require('electron'), ['scripts/check-packaged-resources.cjs', resources, rendererName, ...extraResource],
          { env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }, stdio: 'inherit' });
      }
      if (result.platform === 'darwin' && !macLocalTest) {
        for (const output of result.outputPaths) {
          const app = path.join(output, `${pkg.productName}.app`);
          await verifyMacSignature(app, signing.clientIdentifier);
          await verifyMacSignature(path.join(app, 'Contents/Resources/heart-portal'), signing.portalIdentifier);
          await verifyMacSignature(path.join(app, 'Contents/Resources', skydive), signing.skydiveIdentifier);
        }
      }
    },
    postMake: async (_forgeConfig, makeResults) => {
      if (process.platform === 'darwin') {
        if (buildRelease().version === migration.releaseVersion) {
          const result = makeResults.find(item => item.artifacts.some(file => file.endsWith('.dmg')));
          if (!result || result.arch !== process.arch) throw new Error('Migration requires a native macOS build.');
          const out = path.resolve(_forgeConfig.outDir || 'out');
          const app = path.join(out, `${pkg.productName}-darwin-${result.arch}`, `${pkg.productName}.app`);
          result.artifacts.push(await makeMacMigrationArchive(app, path.join(out, 'make'), macIdentity));
        }
        for (const dmg of makeResults.flatMap(result => result.artifacts).filter(file => file.endsWith('.dmg'))) {
          execFileSync('/usr/bin/codesign', ['--force', '--sign', macIdentity, '--identifier', macDmgIdentifier,
            ...(macLocalTest ? ['--timestamp=none'] : ['--timestamp']),
            ...(process.env.PORTAL_DESKTOP_MAC_KEYCHAIN ? ['--keychain', process.env.PORTAL_DESKTOP_MAC_KEYCHAIN] : []), dmg], { stdio: 'inherit' });
          if (!macLocalTest) await verifyMacSignature(dmg, macDmgIdentifier);
        }
      }
      return makeResults;
    },
  },
  makers: [
    new MakerZIP({}, ['darwin', 'linux', 'win32']),
    new MakerDMG({ title: pkg.productName, icon: path.resolve('resources/branding/app.icns'), format: 'ULFO' }, ['darwin']),
  ],
  plugins: [developmentElectron(pkg.productName, windowsInstaller.executableName, signing.clientIdentifier, macUsage), new VitePlugin({
    build: [
      { entry: 'desktop/main/main.ts', config: 'vite.main.config.ts', target: 'main' },
      { entry: 'desktop/preload/preload.ts', config: 'vite.preload.config.ts', target: 'preload' },
    ],
    renderer: [{ name: rendererName, config: 'vite.renderer.config.ts' }],
  })],
};
export default config;
