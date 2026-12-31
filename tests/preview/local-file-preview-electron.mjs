import assert from 'node:assert/strict';
import { zipSync, strToU8 } from 'fflate';
import { build } from '../../scripts/renderer-build.mjs';
import { desktopDefines } from '../../scripts/home-environment.mjs';
import { mkdtemp, mkdir, writeFile, readFile, realpath, rm, truncate, appendFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { launchDesktop } from '../support/electron-lifecycle.mjs';
import { checkWordRevisions } from './word-revisions.mjs';
const dir = await mkdtemp(path.join(os.tmpdir(), 'being-local-preview-'));
let application;
async function bundle(name, contents, platform = 'browser', resolveDir = process.cwd()) {
  await build({ stdin: { contents, resolveDir, loader: 'tsx' }, bundle: true, platform,
    format: platform === 'node' ? 'cjs' : 'iife', external: platform === 'node' ? ['electron'] : [],
    jsx: 'automatic', define: { 'process.env.NODE_ENV': '"production"', ...desktopDefines(false) }, outfile: path.join(dir, name), logLevel: 'error' });
}
try {
  const workspace = path.join(dir, 'portal-desktop Workspace', 'qimen-study'); await mkdir(workspace,{recursive:true});
  const file = path.join(workspace, '八字排盘工具.html');
  const note = path.join(workspace, 'note.txt');
  await writeFile(note, 'Checklist\nQA-NORTH-V2');
  const delivery = path.join(workspace, '交付 测试');
  await mkdir(delivery);
  const fencedFile = path.join(delivery, 'work_123e4567-e89b-42d3-a456-426614174000', '交付 说明.txt');
  await mkdir(path.dirname(fencedFile));
  await writeFile(fencedFile, 'FENCED-PATH-TARGET');
  const fencedMessage = [
    '```text', fencedFile, '```', '',
    '```text', '/usr/bin/python example.py', '```', '',
    '```js', 'const report = "交付 说明.txt";', '```',
  ].join('\n');
  const markdownFile = path.join(delivery, 'plan-week1.md');
  const detailFile = path.join(delivery, '清单.csv');
  const compactName = '很长的交付文件名-'.repeat(4) + 'report.html';
  const compactFile = path.join(workspace, compactName);
  const pdfFile = path.join(workspace, '本机 PDF 预览.pdf');
  const image = path.join(workspace, '分页图片.svg');
  await writeFile(image, '<svg xmlns="http://www.w3.org/2000/svg" width="27" height="18">' + ' '.repeat(512*1024) + '<rect width="27" height="18" fill="red"/></svg>');
  const docx = path.join(workspace, '工作报告.docx');
  const archive = path.join(workspace, '工作资料.zip');
  const recipe = path.join(workspace, 'Dockerfile');
  const literal = 'FROM scratch\n# <img src="ignore"> [link](https://example.org)';
  await writeFile(recipe, literal);
  const script = path.join(workspace, '脚本.custom-format');
  await writeFile(script, '\ufeff' + '中'.repeat(512 * 1024) + '最后一页🙂', 'utf16le');
  const config = path.join(workspace, 'settings.toml');
  await writeFile(config, 'name = "配置文件"');
  const binary = path.join(workspace, 'binary.unknown');
  await writeFile(binary, Buffer.alloc(512 * 1024));
  await writeFile(docx, zipSync({
    'word/document.xml': strToU8('<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>交付</w:t></w:r><w:r><w:t>报告</w:t></w:r></w:p><w:p><w:r><w:t>&lt;img src="example"&gt;</w:t></w:r></w:p></w:body></w:document>'),
    'word/comments.xml': strToU8('private comment'),
    'word/media/unused.png': [new Uint8Array(512*1024), { level: 0 }],
  }));
  await writeFile(archive, zipSync({ '项目/报告.md': [new Uint8Array(512*1024), {level:0}], '说明.txt': strToU8('private text') }));
  const objects = ['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Resources << >> /Contents 4 0 R >>'];
  const stream = '0 0 1 rg 0 0 200 200 re f\n';
  objects.push(`<< /Length ${stream.length} >>\nstream\n${stream}endstream`);
  let pdf = '%PDF-1.4\n'; const offsets = [0];
  objects.forEach((object, i) => { offsets.push(pdf.length); pdf += `${i + 1} 0 obj\n${object}\nendobj\n`; });
  // An unused sparse stream puts the cross-reference table beyond the previous 128 MiB cut-off.
  const streamSize = 129 * 1024 * 1024;
  offsets.push(pdf.length);
  pdf += `5 0 obj\n<< /Length ${streamSize} >>\nstream\n`;
  const end = '\nendstream\nendobj\n';
  const xref = pdf.length + streamSize + end.length;
  await writeFile(pdfFile, pdf);
  await truncate(pdfFile, pdf.length + streamSize);
  await appendFile(pdfFile, `${end}xref\n0 6\n0000000000 65535 f \n${offsets.slice(1).map(offset => String(offset).padStart(10, '0') + ' 00000 n \n').join('')}trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`);
  await writeFile(path.join(dir, 'pdf.worker.min.js'), await readFile('node_modules/pdfjs-dist/build/pdf.worker.min.mjs'));
  const document = heading => `<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="style.css"><h1>${heading}</h1><button id="counter">0</button><p id="isolation"></p><script src="script.js"></script>`;
  await writeFile(file, document('当前对话生成的页面'));
  const target = path.join(delivery, 'out', '.hidden', '(rev)', '报告 100%.txt');
  const adjacent = path.join(delivery, 'out.hidden(rev)', '报告 100%.txt');
  for (const [file, content] of [[target, 'TARGET'], [adjacent, 'DECOY']]) {
    await mkdir(path.dirname(file), {recursive: true});
    await writeFile(file, content);
  }
  const root = process.platform === 'win32' ? delivery : pathToFileURL(delivery).href;
  const link = `[指定文件](<${root}\\out\\.hidden\\(rev)\\报告 100%25.txt>)`;
  await writeFile(markdownFile, '# 一周健身计划\n\n- 记录每日训练\n\n[查看明细](./清单.csv)\n\n' + link);
  await writeFile(detailFile, '训练,次数\n深蹲,21\n');
  await writeFile(path.join(workspace, '清单.csv'), '训练,次数\n根目录,0\n');
  await mkdir(path.join(workspace,'Example.app'));
  await writeFile(path.join(workspace,'.portal-connection.url'),'unsupported fixture');
  await writeFile(path.join(workspace, 'style.css'), 'h1 { color: rgb(12, 90, 120); }');
  await writeFile(path.join(workspace, 'script.js'), `counter.onclick=()=>counter.textContent=Number(counter.textContent)+1; isolation.textContent=typeof window.beings; try { parent.document.body.dataset.compromised='yes'; } catch { isolation.textContent += ':isolated'; }`);
  const shellHTML = (await readFile('desktop/renderer/index.html', 'utf8')).replace('<link rel="icon" type="image/png" href="../../resources/branding/app.png">', '<link rel="stylesheet" href="shell.css">').replace('<script type="module" src="/main.tsx"></script>', '<script src="shell.js"></script>');
  await writeFile(path.join(dir, 'index.html'), shellHTML);
  for (const file of ['desktop-chat.css','chat-fonts.css','NotoSansSC.ttf','highlight.css'])
    await writeFile(path.join(dir,file),await readFile(path.join('desktop/generated',file)));
  await bundle('preload.js', process.env.LOCAL_PREVIEW_LEGACY==='1'
    ? (await readFile('desktop/preload/preload.ts','utf8')).replace(/^  checkLocalFiles:.*\r?\n/m,'')
    : `import './desktop/preload/preload';`, 'node', process.env.LOCAL_PREVIEW_LEGACY === '1' ? path.resolve('desktop/preload') : process.cwd());
  await bundle('shell.js', `
    import {WorkArtifactFile} from './desktop/renderer/shared/components/work-artifact-file';
    import workStyles from './desktop/renderer/work/work.module.scss';
    import './desktop/renderer/app/styles.scss';
    import {createRoot} from 'react-dom/client';
    import {AttachmentFileViewer} from './desktop/renderer/preview/components/attachment-file-viewer';
    import {localFileChanges} from './desktop/renderer/shared/services/local-file-availability';
    import {initializeLocale} from './desktop/shared/i18n';
    window.fixtureLocale=initializeLocale;
    import {ChatMessageMarkdown, Markdown} from './desktop/renderer/shared/components/markdown';
    window.fixtureFiles=localFileChanges;
    import {EditContextMenu} from './desktop/renderer/shared/components/context-menu';
    import {useState} from 'react';
    import {WorkTaskPreview} from './desktop/renderer/chat/components/work-task-preview';
    import {ChatActivity} from './desktop/renderer/shared/components/chat-activity';
    import {newToolActivity, completeToolActivity} from './desktop/renderer/chat/models/tool-activity';
    const entries = [newToolActivity([], {call_id:'file-write',name:'portal_file_write'}, 'entry', Date.now())];
    completeToolActivity(entries, {call_id:'file-write',path:${JSON.stringify(file)},is_error:false,summary:'文件已保存'});
    const toolRun = {kind:'run',id:'run',entries,start:Date.now(),end:Date.now(),label:'已完成',hint:'',arg:'',outcome:'done'};
    function TaskPreviewFixture() {
      const [open,setOpen]=useState(false);
      return <><button onClick={()=>setOpen(true)}>查看任务测试结果</button>{open && <WorkTaskPreview
        task={{id:'work_fixture',title:'一周健身里程碑',stage:'review',createdAt:0,project:'健身',executor:'codex',criteria:['包含一周训练安排'],
          execution:{runPolicy:{inheritedFrom:'Codex',approvalPolicy:'on-request',reviewer:'automatic',sandbox:'workspace-write',networkAccess:false}},
          result:{id:'result_fixture',at:0,status:'done',summary:'文件已生成',files:[
          {path:${JSON.stringify(path.join(dir,'snapshot','plan-week1.md'))},source:${JSON.stringify(markdownFile)},name:'plan-week1.md'},
          {path:${JSON.stringify(file)},name:'八字排盘工具.html'},
          {path:${JSON.stringify(path.join(workspace,'missing.html'))},name:'missing.html'},
        ]}}} close={()=>setOpen(false)} openWork={()=>{}} send={()=>{}}/>}</>;
    }

    createRoot(document.getElementById('root')).render(<AttachmentFileViewer><div id="compact-file" className={workStyles.work} style={{width:180,maxWidth:180}}><WorkArtifactFile file={{path:${JSON.stringify(compactFile)},name:${JSON.stringify(compactName)}}}/></div><div className="workspace-body" style={{height:"100vh"}}><div className="workspace-stage"><div id="chat-frame" data-chat-host="desktop"><div className="chat-root" style={{padding:24}}><div className="message being"><div className="content">{${process.env.LOCAL_PREVIEW_TOOL_ACTIVITY === '1'} ? <ChatActivity run={toolRun} showDetails={false}/> : <Markdown chat content={${JSON.stringify(`页面已生成，点击下面的文件即可在当前对话中预览。\n\n[预览页面](<${file}>)\n\n你可以继续告诉我需要修改的地方。`)}}/>}</div></div><Markdown chat content={${JSON.stringify(`[预览 PDF](<${pdfFile}>)`)}}/><Markdown chat content={${JSON.stringify(`[不支持预览](<${pathToFileURL(path.join(workspace, '.portal-connection.url')).href}>)\n\n[不存在](<${path.join(workspace, 'missing.html')}>)\n\n` + '`' + path.join(workspace, 'Example.app') + '` ' + '`' + path.join(workspace, '.portal-connection.url') + '`')}}/><div id="inline-paths"><Markdown chat content={${JSON.stringify('请检查 `src/app.ts` 和 `README.md`，再讨论 `Cargo.toml`、`main.rs`、`main.go`、`report.docx`、`archive.zip`。')}}/></div><div id="repeat-note"><Markdown chat content={${JSON.stringify(`[清单](<${note}>)\n\n[再看清单](<${note}>)`)}}/></div><TaskPreviewFixture/><textarea aria-label="继续修改" defaultValue="把标题改成蓝色"/>
      <div id="fenced-path"><ChatMessageMarkdown content={${JSON.stringify(fencedMessage)}} onPlace={()=>{}}/></div>
      <EditContextMenu appearance="chat" edit={async()=>true}/></div></div></div></div><div id="archives" hidden>
      {${JSON.stringify([docx,archive,image,recipe,script,config,binary].map(file=>({path:file,name:path.basename(file)})))}.map(file => <WorkArtifactFile key={file.path} file={file}/>)}
    </div></AttachmentFileViewer>);
  `);
  await bundle('main.cjs', `
    import {app,protocol,ipcMain} from 'electron';
    import {createMainWindow} from './desktop/main/app/window';
    import {registerLocalProtocol,configureLocalSession} from './desktop/main/app/protocol';
    import {LocalFilePreviews} from './desktop/main/app/local-file-preview';
    app.setPath('userData',process.env.PORTAL_DESKTOP_USER_DATA);
    protocol.registerSchemesAsPrivileged([{scheme:'beings',privileges:{standard:true,secure:true,supportFetchAPI:true,stream:true}}]);
    app.whenReady().then(()=>{
      const files=new LocalFilePreviews(()=>${JSON.stringify(workspace)});
      registerLocalProtocol(${JSON.stringify(dir)},{handle:async()=>new Response('fixture')}, { localFiles: files });configureLocalSession();
      const {window}=createMainWindow({shellURL:()=> 'beings://desktop/',isQuitting:()=>true,isSessionEnding:()=>false,markSessionEnding:()=>{},openExternal:()=>{},onBrowser:()=>{},onClosed:()=>{}});
      globalThis.chunkBytes=0;
      globalThis.revealFile=p=>files.reveal(p,file=>console.log('Revealed file: '+file));
      for(const [channel,run] of [
        ['beings:local-file-preview',(p,hash)=>files.previewForWindow(p,hash,window.webContents)],
        ['beings:local-file-hash',id=>files.digest(id,window.webContents)],
        ['beings:local-file-chunk',async(id,offset,length)=>{
          const bytes=await files.chunk(id,offset,length,window.webContents);
          globalThis.chunkBytes+=bytes.length;
          return bytes;
        }],
        ['beings:local-file-release',id=>files.release(id,window.webContents)],
        ['beings:local-files-check',paths=>files.available(paths)],
        ['beings:local-file-reveal',globalThis.revealFile],
      ]) ipcMain.handle(channel,(event,...args)=>{
        if(event.senderFrame!==window.webContents.mainFrame)throw new Error('Untrusted');
        return run(...args);
      });
    });
  `, 'node');
  application = await launchDesktop({ args: [path.join(dir, 'main.cjs')], env: { ...process.env, PORTAL_DESKTOP_USER_DATA: path.join(dir, 'profile') } });
  const page = await application.firstWindow();
  if (process.env.LOCAL_PREVIEW_LEGACY === '1') assert.equal(await page.evaluate(() => typeof window.beings.checkLocalFiles), 'undefined');
  const revealAndCheck = async file => {
    const expected = await realpath(file);
    const revealed = application.waitForEvent('console', {
      predicate: message => message.text() === 'Revealed file: ' + expected,
      timeout: 5000,
    });
    await Promise.all([revealed, page.getByRole('button', {name: '打开所在文件夹', exact: true}).click()]);
  };
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  const assertPreviewError = async (hasText) => {
    const panel = page.locator('.client-file-viewer');
    const alert = panel.getByRole('alert').filter({hasText});
    await alert.waitFor();
    // A visually hidden 1px description also passes Playwright's visibility check.
    const readable = await alert.evaluate(node => {
      const style = getComputedStyle(node);
      const [r, g, b] = style.color.match(/\d+/g).map(Number);
      return node.clientHeight >= parseFloat(style.fontSize) && node.clientWidth > 1 &&
        node.scrollWidth <= node.clientWidth && style.clipPath === 'none' && r > g && r > b;
    });
    assert(readable, 'Preview errors must be readable in red without hovering');
    assert.equal(await panel.locator('.chat-error-indicator').count(), 0);
  };
  const chat = page.locator('#chat-frame');
  const card = chat.getByRole('button', {name:'预览文件：八字排盘工具.html', exact:true});
  await card.waitFor();
  const fenced = chat.locator('#fenced-path');
  const fencedCard = fenced.getByRole('button', {name: '预览文件：交付 说明.txt', exact: true});
  await fenced.locator('.chat-local-file-card [data-local-file]').waitFor({timeout: 5000});
  assert.equal(await fenced.locator('.chat-local-file-card').count(), 1);
  assert.equal(await fencedCard.getAttribute('data-local-file'), fencedFile);
  assert.equal(await fenced.locator('[data-work-task]').count(), 0);
  assert.deepEqual(await fenced.locator('pre code').allTextContents(), [
    '/usr/bin/python example.py', 'const report = "交付 说明.txt";',
  ]);
  await fencedCard.click();
  await page.locator('.client-file-viewer pre').filter({hasText: 'FENCED-PATH-TARGET'}).waitFor({timeout: 5000});
  await page.getByRole('button', {name: '关闭文件预览', exact: true}).click();
  await page.locator('.client-file-viewer').waitFor({state: 'detached'});
  const repeated = chat.locator('#repeat-note');
  assert.equal(await repeated.locator('.chat-local-file-card').count(), 1);
  for (const entry of [repeated.getByRole('button', {name: '预览文件：note.txt', exact: true}),
    repeated.locator('button.chat-local-file-link', {hasText: '再看清单'})]) {
    await entry.click({timeout: 5000});
    await page.locator('.client-file-viewer').getByText(/QA-NORTH-V2/).waitFor({timeout: 5000});
    await revealAndCheck(note);
    await page.getByRole('button', {name: '关闭文件预览', exact: true}).click();
    await page.locator('.client-file-viewer').waitFor({state: 'detached'});
  }
  console.log('PB-92 PASS: one card, two opens verified against note.txt and QA-NORTH-V2');
  const cardSize = button => button.evaluate(node => {
    // Compare layout pixels, independent of subpixel rounding during hover.
    const card = node.closest('[data-slot="file-card"]');
    return { width: card.offsetWidth, height: card.offsetHeight };
  });
  const assertUnavailableLinkStyle = async button => {
    await button.waitFor();
    const appearance = await button.evaluate(node => {
      const style = getComputedStyle(node);
      return {borderStyle: style.borderStyle, background: style.backgroundColor,
        decoration: style.textDecorationLine, previewable: node.hasAttribute('data-local-file')};
    });
    assert.deepEqual(appearance, {borderStyle: 'none', background: 'rgba(0, 0, 0, 0)',
      decoration: 'underline', previewable: false}, 'Unavailable files must keep link styling without enabling preview actions');
  };
  await assertUnavailableLinkStyle(chat.getByRole('button', {name: '查看文件问题：missing.html', exact: true}));
  const compact = page.locator('#compact-file');
  await compact.getByRole('button', {name: `查看文件问题：${compactName}`, exact: true}).waitFor();
  const missingReason = process.env.LOCAL_PREVIEW_LEGACY === '1' ? '文件暂时无法预览' : '这台电脑上未找到文件';
  assert.equal(await compact.locator('[title]:not(button)').innerText(), compactName);
  assert.match(await compact.locator('small').innerText(), new RegExp(missingReason));
  assert.equal(await chat.locator('#inline-paths').innerText(), '请检查 src/app.ts 和 README.md，再讨论 Cargo.toml、main.rs、main.go、report.docx、archive.zip。');
  assert.equal(await chat.locator('code button').count(), 0, 'Unavailable inline code must remain prose');
  const assertCompactLayout = async (hasPath = false) => {
    const layout = await compact.evaluate(root => {
      const label = root.querySelector('[title]:not(button)');
      const icon = root.querySelector('svg');
      const a = (root.querySelector('small') ? label.parentElement : label).getBoundingClientRect();
      const b = icon.getBoundingClientRect();
      const row = getComputedStyle(label.parentElement);
      return {display: row.display, padding: row.padding, decoration: row.textDecorationLine, centers: Math.abs(a.y + a.height / 2 - b.y - b.height / 2), truncated: label.scrollWidth > label.clientWidth,
        overflow: root.scrollWidth > root.clientWidth, ellipsis: getComputedStyle(label).textOverflow};
    });
    assert.equal(layout.display, 'grid');
    assert.equal(layout.padding, '4px 8px');
    assert.equal(layout.decoration, 'none');
    assert.ok(layout.centers < 1, 'Work file icon must stay centered next to its label');
    assert.equal(layout.truncated, true, 'A long file name must fit the compact item');
    assert.equal(layout.ellipsis, 'ellipsis');
    assert.equal(layout.overflow, false, 'Work file item must not overflow its column');
    assert.equal(await compact.locator('[data-local-file]').count(), hasPath ? 1 : 0);
  };
  await assertCompactLayout(true);
  // Unknown checks must not be presented as a confirmed file problem.
  await page.evaluate(file => window.fixtureFiles.dispatchEvent(new CustomEvent(file,{detail:null})), compactFile);
  await compact.getByRole('button').waitFor({state: 'detached'});
  assert.equal(await compact.innerText(), compactName);
  await assertCompactLayout();

  await writeFile(compactFile, document('工作台结果'));
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await compact.getByRole('button', {name: compactName, exact: true}).waitFor();
  assert.equal(await compact.locator('small').count(), 0);
  await assertCompactLayout(true);

  await chat.getByRole('button', {name: '查看任务测试结果', exact: true}).click();
  const taskPreview = chat.getByRole('dialog', {name: '任务小窗', exact: true});
  const deliveryFiles = taskPreview.getByRole('list', {name: '交付文件', exact: true});
  const markdownLink = deliveryFiles.getByRole('button', {name: 'plan-week1.md', exact: true});
  await taskPreview.waitFor();
  assert.equal(await taskPreview.getByText(/权限详情|审批 on-request|沙箱 workspace-write/).count(), 0);
  assert.equal(await markdownLink.getAttribute('data-local-file'), markdownFile);
  await markdownLink.waitFor();
  await deliveryFiles.getByRole('button', {name: '八字排盘工具.html', exact: true}).waitFor();
  // Resolving a missing file adds a second line and moves the disclosure below it.
  const missingDelivery = deliveryFiles.getByRole('button', {name: '查看文件问题：missing.html', exact: true});
  await missingDelivery.waitFor();
  await taskPreview.evaluate(dialog => Promise.all(dialog.getAnimations().map(animation => animation.finished)));
  assert.equal(await deliveryFiles.getByRole('listitem').count(), 3);
  assert.equal(await deliveryFiles.locator('[data-slot="file-card"], details, [aria-expanded]').count(), 0);
  const fileRowAppearance = row => row.evaluate(node => {
    const {display, gap, textDecorationLine, minHeight} = getComputedStyle(node);
    return {display, gap, textDecorationLine, minHeight, iconWidth: node.querySelector('svg')?.getAttribute('width')};
  });
  const detailFileAppearance = await fileRowAppearance(compact.locator('button[data-local-file]'));
  assert.deepEqual(await fileRowAppearance(markdownLink), detailFileAppearance);
  assert.equal(await markdownLink.innerText(), 'plan-week1.md');
  assert.equal(await taskPreview.getByRole('heading', {name: '一周健身计划'}).count(), 0);
  const executionNotes = taskPreview.getByText('执行说明', {exact: true});
  assert.equal(await executionNotes.locator('..').getAttribute('open'), null);
  await executionNotes.click();
  await taskPreview.getByText('文件已生成', {exact: true}).waitFor();
  await executionNotes.click();
  assert.deepEqual(await fileRowAppearance(missingDelivery), {...detailFileAppearance, minHeight: '48px'});
  assert.equal(await missingDelivery.getAttribute('data-local-file'), path.join(workspace, 'missing.html'));
  assert.match(await missingDelivery.locator('small').innerText(), new RegExp(missingReason));
  const taskFrame = chat;
  await taskFrame.evaluate(frame => { frame.style.width = '320px'; });
  assert(await taskPreview.evaluate(dialog => dialog.scrollWidth === dialog.clientWidth));
  await mkdir('test-results/work', {recursive: true});
  await taskPreview.screenshot({path: 'test-results/work/chat-task-file-list-narrow.png'});
  await taskFrame.evaluate(frame => { frame.style.width = '100%'; });
  await taskPreview.screenshot({path: 'test-results/work/chat-task-file-list.png'});
  await taskPreview.locator('#work-preview-note').fill('检查第二天的安排');
  await markdownLink.click();
  await page.getByRole('heading', {name: '一周健身计划', exact: true}).waitFor();
  await page.getByText('记录每日训练', {exact: true}).waitFor();
  await taskPreview.waitFor({state:'hidden'});
  await revealAndCheck(markdownFile);
  const previewLinks = page.locator('.client-file-viewer [data-local-file]');
  await previewLinks.filter({hasText: '报告 100%.txt'}).click({timeout: 5000});
  assert.equal(await page.locator('.client-file-viewer pre').innerText(), 'TARGET');
  await revealAndCheck(target);
  await page.getByRole('button', {name: '关闭文件预览', exact: true}).click();
  await markdownLink.click();
  await previewLinks.filter({hasText: '清单.csv'}).click({timeout: 5000});
  await page.getByRole('cell', {name:'深蹲', exact:true}).waitFor({timeout: 5000});
  await revealAndCheck(detailFile);
  await page.getByRole('button', {name: '关闭文件预览', exact: true}).click();
  await page.locator('.client-file-viewer').waitFor({state: 'detached'});
  await taskPreview.waitFor({state:'visible'});
  assert.equal(await taskPreview.locator('#work-preview-note').inputValue(),'检查第二天的安排');
  await taskPreview.getByRole('button', {name: '关闭任务小窗', exact: true}).click();
  await taskPreview.waitFor({state: 'detached'});
  if (process.env.LOCAL_PREVIEW_LEGACY !== '1') {
    await chat.getByRole('button', {name: '查看文件问题：.portal-connection.url', exact: true}).click();
    await page.locator('.client-file-viewer').evaluate(panel => panel.style.setProperty('--file-preview-width', '280px'));
    await assertPreviewError('文件存在，但暂不支持此格式');
    await page.getByRole('button', {name: '重试读取', exact: true}).click();
    await assertPreviewError('文件存在，但暂不支持此格式');
    await revealAndCheck(path.join(workspace, '.portal-connection.url'));
    await page.getByRole('button', {name: '关闭文件预览', exact: true}).click();
    await page.locator('.client-file-viewer').waitFor({state: 'detached'});
    await chat.getByRole('button', {name: '查看文件问题：missing.html', exact: true}).click();
    await page.getByRole('alert').filter({hasText: '这台电脑上未找到文件'}).waitFor();
    assert.equal(await page.getByRole('button', {name: '打开所在文件夹', exact: true}).count(), 0);
    await page.getByRole('button', {name: '关闭文件预览', exact: true}).click();
    await page.locator('.client-file-viewer').waitFor({state: 'detached'});
  }
  if (process.env.LOCAL_PREVIEW_TOOL_ACTIVITY === '1') {
    assert.equal(await chat.locator('.run-artifacts .chat-local-file-card').count(),1,'Tool completion produces a file card without an assistant link');
    assert.equal(await chat.locator('.run-activity').count(),0,'Artifact stays visible when the reasoning chain is hidden');
  }
  if (process.env.LOCAL_FILE_CARD_SCREENSHOT) {
    await chat.locator('.message.being .content').screenshot({path:process.env.LOCAL_FILE_CARD_SCREENSHOT});
  }
  await card.click();
  const preview = page.frameLocator('iframe[title="HTML 文件预览"]');
  await preview.getByRole('heading', {name:'当前对话生成的页面'}).waitFor();
  // Compare all three states with the same preview pane open.
  await card.hover();
  const originalSize = await cardSize(card);
  // Refreshing the open preview must invalidate the chat card without a chat
  // focus/click triggering its own independent filesystem check.
  await rm(file);
  await page.getByRole('button', {name: '刷新', exact: true}).click();
  await assertPreviewError(missingReason);
  await card.waitFor({state: 'detached'});
  const deleted = chat.getByRole('button', {name: '查看文件问题：八字排盘工具.html', exact: true});
  await assertUnavailableLinkStyle(deleted);
  assert.deepEqual(await cardSize(deleted), originalSize, 'Deletion must keep the same card size');
  assert.match(await chat.getByRole('button', {name: '查看文件问题：八字排盘工具.html', exact: true}).getAttribute('title'), new RegExp(missingReason));
  assert.equal(await chat.locator('[data-local-file]').evaluateAll((nodes, file) => nodes.filter(node => node.dataset.localFile === file).length, file), 0);
  await writeFile(file, document('当前对话生成的页面'));
  await page.getByRole('button', {name: '刷新', exact: true}).click();
  await preview.getByRole('heading', {name: '当前对话生成的页面'}).waitFor();
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await card.waitFor();
  assert.deepEqual(await cardSize(card), originalSize, 'Recovery must keep the same card size');
  // Boolean false from the legacy main/preload still invalidates the card.
  await page.getByRole('button', {name: '刷新', exact: true}).hover();
  await page.evaluate(file => window.fixtureFiles.dispatchEvent(new CustomEvent(file,{detail:false})), file);
  await card.waitFor({state: 'detached'});
  assert.match(await chat.getByRole('button', {name: '查看文件问题：八字排盘工具.html', exact: true}).getAttribute('title'), /文件暂时无法预览/);
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await card.waitFor();
  await revealAndCheck(file);
  // A hot-reloaded shell can expose a new button before the old main has its IPC handler.
  await application.evaluate(({ipcMain})=>ipcMain.removeHandler('beings:local-file-reveal'));
  await page.getByRole('button',{name:'打开所在文件夹',exact:true}).click();
  await assertPreviewError('完全退出并重新启动客户端');
  assert.equal(await preview.getByRole('heading',{name:'当前对话生成的页面'}).count(),1);
  await application.evaluate(({ipcMain})=>ipcMain.handle('beings:local-file-reveal',(event,p)=>{
    if(event.senderFrame!==event.sender.mainFrame)throw new Error('Untrusted');
    return globalThis.revealFile(p);
  }));
  await page.getByRole('button',{name:'重新打开所在文件夹',exact:true}).click();
  await page.getByRole('alert').waitFor({state:'detached'});
  assert.equal(await preview.locator('h1').evaluate(node=>getComputedStyle(node).color), 'rgb(12, 90, 120)');
  await preview.getByRole('button', {name:'0',exact:true}).click();
  assert.equal(await preview.locator('#counter').innerText(),'1');
  assert.equal(await preview.locator('#isolation').innerText(),'undefined:isolated');
  assert.equal(await page.locator('body').getAttribute('data-compromised'),null);
  assert.equal(await chat.getByRole('textbox', {name:'继续修改'}).inputValue(),'把标题改成蓝色');
  await page.getByRole('radio', {name:'源码',exact:true}).click();
  assert.match(await page.locator('.client-file-body').innerText(), /<h1>当前对话生成的页面<\/h1>/);
  // A response past the old text limit must reach the last byte and support random source reads.
  await writeFile(file, '<!--' + ' '.repeat(3*1024*1024) + '-->' + document('分块加载完成'));
  await page.getByRole('button', {name:'刷新',exact:true}).click();
  await preview.getByRole('heading', {name:'分块加载完成'}).waitFor();
  await page.getByRole('radio',{name:'源码',exact:true}).click();
  const pager = page.getByLabel('页码（1–49）');
  await pager.fill('49');
  await pager.press('Enter');
  await page.locator('.client-file-body pre').filter({hasText:'分块加载完成'}).waitFor();
  await writeFile(file, document('同一文件修改完成'));
  await page.getByRole('button', {name:'上一页',exact:true}).click();
  await page.getByRole('alert').filter({hasText:'文件已变化'}).waitFor();
  await page.getByRole('button', {name:'刷新',exact:true}).click();
  await preview.getByRole('heading', {name:'同一文件修改完成'}).waitFor();
  await page.getByRole('button', {name:'展开全部',exact:true}).click();
  assert.equal(await page.locator('.client-file-viewer.maximized').count(),1);
  await page.getByRole('button', {name:'恢复对话',exact:true}).click();
  await page.getByRole('button', {name:'关闭文件预览',exact:true}).click();
  await page.locator('.client-file-viewer').waitFor({state:'detached'});
  await card.click({button:'right'});
  await page.getByRole('menuitem', {name:'预览文件'}).click();
  await preview.getByRole('heading', {name:'同一文件修改完成'}).waitFor();
  assert.equal(await chat.getByRole('button', {name:'预览文件：missing.html',exact:true}).count(),0);
  assert.equal(await chat.locator('[data-local-file]').count(),5);
  await chat.getByRole('button', {name: '查看文件问题：missing.html', exact: true}).click({button:'right'});
  await page.getByRole('menuitem',{name:'预览文件'}).waitFor({state:'hidden'});
  await page.keyboard.press('Escape');
  await page.locator('.client-file-viewer').waitFor({state:'detached'});
  await rm(file);
  // Activate the already-rendered card without a focus check replacing it
  // between native pointer-down/up; normal pointer activation is tested above.
  await card.dispatchEvent('click');
  await card.waitFor({state:'detached'});
  await page.locator('.client-file-viewer').getByRole('alert').filter({hasText: missingReason}).waitFor();
  await page.getByRole('button', {name:'关闭文件预览', exact:true}).click();
  await page.locator('.client-file-viewer').waitFor({state:'detached'});
  // Pointer-enter is the refresh trigger. Earlier context-menu/close actions
  // can leave the native pointer over this text before the file is created.
  await page.mouse.move(0, 0);
  const missingLink = chat.getByRole('button', {name: '查看文件问题：missing.html', exact: true});
  await missingLink.evaluate(node => {
    window.recoveryPointerEntered = false;
    node.addEventListener('pointerenter', () => { window.recoveryPointerEntered = true; }, {once: true});
  });
  await writeFile(path.join(workspace,'missing.html'),document('稍后生成的文件'));
  await missingLink.hover();
  assert.equal(await page.evaluate(() => window.recoveryPointerEntered), true, 'Recovery must actually enter the link after the file exists');
  await chat.getByRole('button',{name:'预览文件：missing.html',exact:true}).click();
  await preview.getByRole('heading',{name:'稍后生成的文件'}).waitFor();
  await page.getByRole('button', {name:'关闭文件预览',exact:true}).click();
  await page.locator('.client-file-viewer').waitFor({state:'detached'});
  // Refocusing the chat while the click's async file check is pending must not cancel it.
  await chat.getByRole('button',{name:'预览文件：missing.html',exact:true}).evaluate(node=>{node.click();window.dispatchEvent(new Event('focus'));});
  await preview.getByRole('heading',{name:'稍后生成的文件'}).waitFor({timeout:3000});
  await rm(path.join(workspace,'missing.html'));
  await page.getByRole('button',{name:'打开所在文件夹',exact:true}).click();
  await page.getByRole('alert').filter({hasText:'文件已移动或删除'}).waitFor();
  await page.getByRole('button', { name: '关闭文件预览', exact: true }).click();
  const pdfCard = chat.getByRole('button', { name: '预览文件：本机 PDF 预览.pdf', exact: true });
  const renderedPdf = () => page.waitForFunction(() => {
    const canvas = document.querySelector('canvas[aria-label="PDF 第 1 页"]');
    if (!canvas?.width) return false;
    const pixel = canvas.getContext('2d').getImageData(10, 10, 1, 1).data;
    return pixel[2] === 255 && pixel[0] === 0 && pixel[3] === 255;
  });
  await application.evaluate(() => { globalThis.chunkBytes = 0; });
  await pdfCard.click(); await renderedPdf();
  const pdfBytes = await application.evaluate(() => globalThis.chunkBytes);
  assert.ok(pdfBytes > 0 && pdfBytes < 1024*1024, 'First page should require less than one MiB');
  console.log('PASS: first page of a 129 MiB local PDF rendered with',pdfBytes,'bytes over IPC.');
  await page.getByRole('button', { name: '关闭文件预览', exact: true }).click();
  await page.reload();
  await pdfCard.click(); await renderedPdf();
  const history = await page.evaluate(() => JSON.parse(localStorage.getItem('beings:recent-local-files')).entries);
  assert.equal(history.filter(entry => entry.path.endsWith('本机 PDF 预览.pdf')).length, 1);
  assert.equal(history[0].source, 'local');
  await page.getByRole('button', { name: '关闭文件预览', exact: true }).click();
  await pdfCard.hover();
  await mkdir('output/playwright', { recursive: true });
  await pdfCard.locator('..').screenshot({ path: 'output/playwright/local-pdf-card.png' });
  await page.locator('#archives').evaluate(node => { node.hidden = false; });
  if (process.env.LOCAL_PREVIEW_LEGACY !== '1') {
    await page.locator('#archives [data-local-file]').filter({hasText:path.basename(binary)}).click();
    await assertPreviewError('文件存在，但暂不支持此格式');
    await writeFile(binary, '恢复为纯文本');
    await page.getByRole('button', {name: '重试读取', exact: true}).click();
    await page.locator('.client-file-body pre').filter({hasText:'恢复为纯文本'}).waitFor();
    await page.getByRole('button', {name:'关闭文件预览',exact:true}).click();
    await page.locator('.client-file-viewer').waitFor({state:'detached'});
  }
  for (const [file, text] of [[docx, '交付报告\n<img src="example">'], [archive, '项目/报告.md\n说明.txt'], [recipe, literal], [config, 'name = "配置文件"']]) {
    await page.locator('#archives [data-local-file]').filter({hasText:path.basename(file)}).click();
    const body = page.locator('.client-file-viewer .client-file-body');
    await body.locator('pre').waitFor();
    assert.equal(await body.innerText(), text);
    assert.equal(await body.locator('img').count(), 0);
    await page.getByRole('button', { name: '关闭文件预览', exact: true }).click();
    await page.locator('.client-file-viewer').waitFor({state:'detached'});
  }
  await application.evaluate(() => { globalThis.chunkBytes = 0; });
  await page.locator('#archives [data-local-file]').filter({hasText:path.basename(script)}).click();
  const sourceText = page.locator('.client-file-viewer .client-file-body pre');
  await sourceText.waitFor();
  assert.match(await sourceText.textContent(), /^中+$/);
  const scriptPager = page.getByLabel('页码（1–17）');
  await scriptPager.fill('17');
  await scriptPager.press('Enter');
  await sourceText.filter({hasText:'最后一页🙂'}).waitFor();
  assert.ok(await application.evaluate(() => globalThis.chunkBytes < 128 * 1024));
  await page.getByRole('button', { name: '关闭文件预览', exact: true }).click();
  await page.locator('.client-file-viewer').waitFor({state:'detached'});
  await page.locator('#archives [data-local-file]').filter({hasText:path.basename(image)}).click();
  await page.waitForFunction(()=>document.querySelector('.file-preview-image img')?.naturalWidth === 27);
  await page.getByRole('button', { name: '关闭文件预览', exact: true }).click();
  await page.locator('.client-file-viewer').waitFor({state:'detached'});
  await checkWordRevisions(async (bytes, locale) => {
    await writeFile(docx, bytes);
    await page.evaluate(language => window.fixtureLocale(language), locale);
    await application.evaluate(() => { globalThis.chunkBytes = 0; });
    await page.locator('#archives [data-local-file]').filter({hasText:path.basename(docx)}).click();
    const panel = page.locator('.client-file-viewer');
    const text = await panel.locator('.client-file-body pre').innerText();
    const status = await panel.getByRole('status').allInnerTexts();
    const chunkBytes = await application.evaluate(() => globalThis.chunkBytes);
    await panel.getByRole('button', {name:locale === 'zh' ? '关闭文件预览' : 'Close file preview', exact:true}).click();
    await panel.waitFor({state:'detached'});
    return { text, status, chunkBytes };
  });
  assert.deepEqual(errors,[]);
  console.log('PASS: local HTML availability, click, context menu, reveal folder, CSS/JS, isolation, refresh, same chat draft, task file list and Markdown, DOCX and ZIP previews, missing/deleted files, native PDF card and preview after reload.');
} catch (error) {
  if (application) {
    const page = await application.firstWindow();
    console.error('Preview at failure:', await page.locator('.client-file-viewer').textContent({timeout:1000}).catch(() => 'closed'));
  }
  throw error;
} finally {
  await application?.close();
  await rm(dir,{recursive:true,force:true});
}
