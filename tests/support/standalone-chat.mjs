// Isolated legacy frame tests build a private ChatApp. Never write it to Vite's public directory.
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { build } from '../../scripts/renderer-build.mjs';

export async function standaloneChat(
  directory,
  { inspectSession = false, localFilePreview = false, development = false } = {},
) {
  const { outputFiles } = await build({
    stdin: {
      resolveDir: process.cwd(),
      loader: 'tsx',
      contents: `
      import './desktop/renderer/chat/document.scss';
      import {StrictMode} from 'react';
      import {createRoot} from 'react-dom/client';
      import {IntelligentUIExamples} from './desktop/renderer/chat/components/intelligent-ui-examples';
      import {ChatApp, ChatView} from './desktop/renderer/chat/page';
      import {useChatSession} from './desktop/renderer/chat/hooks/use-chat-session';
      import {LocalFileAction,requestLocalFilePreview} from './desktop/renderer/shared/components/local-file-link';
      import {ChatHost} from './desktop/renderer/shared/services/chat-host';
      const host = new URLSearchParams(location.search).has('desktop_probe')
        ? new ChatHost(location.href, { ready() {} }) : undefined;
      function SessionProbe(){
        const session=useChatSession(undefined, host);
        window.session=session;
        return session ? <ChatView {...session} keywordNavigation mobileWeb={false}/> : null;
      }
      createRoot(document.getElementById('root')).render(<StrictMode><LocalFileAction.Provider value={${localFilePreview ? 'requestLocalFilePreview' : 'undefined'}}>${inspectSession ? '<SessionProbe/>' : '<ChatApp inlineExamples={IntelligentUIExamples}/>'}</LocalFileAction.Provider></StrictMode>);
    `,
    },
    bundle: true,
    write: false,
    outfile: 'chat.js',
    minify: true,
    jsx: 'automatic',
    platform: 'browser',
    format: 'iife',
    define: { 'process.env.NODE_ENV': development ? '"development"' : '"production"', PORTAL_DESKTOP_HOME_DEV: 'false' },
  });
  const assets = new Map([
    [
      '/chat.html',
      Buffer.from(`<!doctype html><html lang="zh-CN" data-chat-host="desktop">
    <meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
    <link rel="stylesheet" href="/highlight.css"><link rel="stylesheet" href="/chat-fonts.css">
    <link rel="stylesheet" href="/chat.css"><div id="root"></div><script src="/chat.js"></script></html>`),
    ],
  ]);
  for (const file of outputFiles)
    assets.set('/' + path.basename(file.path), Buffer.from(file.contents));
  for (const name of [
    'highlight.css',
    'chat-fonts.css',
    'NotoSansSC.ttf',
    'iui-runtime.html',
    'client-context.html',
    'client-context.js',
  ])
    assets.set('/' + name, await readFile(path.join('desktop/generated', name)));
  if (directory)
    await Promise.all(
      [...assets].map(([name, value]) => writeFile(path.join(directory, name.slice(1)), value)),
    );
  return assets;
}
