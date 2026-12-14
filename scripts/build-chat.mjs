import { mkdir, readFile, writeFile, copyFile, rm, cp } from "node:fs/promises";
import path from 'node:path';
import postcss from 'postcss';
import { build } from "./renderer-build.mjs";
import { useDevHome } from './home-environment.mjs';
import { copyRendererLicenses, writeThirdPartyLicenses } from './third-party-licenses.mjs';

const output = path.resolve("desktop/generated");
await mkdir(output, { recursive: true });
for (const file of ['chat-fonts.css', 'NotoSansSC.ttf', 'OFL.txt']) await copyFile('desktop/renderer/chat/assets/fonts/' + file, path.join(output, file));
await copyRendererLicenses(output);
await copyFile('node_modules/pdfjs-dist/build/pdf.worker.min.mjs',path.join(output,'pdf.worker.min.js'));
await cp('node_modules/pdfjs-dist/cmaps',path.join(output,'pdf-cmaps'),{recursive:true});
await cp('node_modules/pdfjs-dist/standard_fonts',path.join(output,'pdf-fonts'),{recursive:true});
// useWasm:false still loads these JS image decoders dynamically from wasmUrl.
await mkdir(path.join(output,'pdf-decoders'),{recursive:true});
for (const file of ['jbig2_nowasm_fallback.js', 'openjpeg_nowasm_fallback.js',
  'LICENSE_JBIG2', 'LICENSE_PDFJS_JBIG2', 'LICENSE_OPENJPEG', 'LICENSE_PDFJS_OPENJPEG']) {
  await copyFile(path.join('node_modules/pdfjs-dist/wasm',file),path.join(output,'pdf-decoders',file));
}
const pptxBuild=await build({entryPoints:['desktop/renderer/preview/pptx-runtime.ts'],bundle:true,format:'iife',platform:'browser',minify:true,metafile:true,outfile:path.join(output,'pptx-preview.js')});
await copyFile('desktop/renderer/preview/pptx-preview.html',path.join(output,'pptx-preview.html'));
// The desktop shell owns ChatApp. The example panel has its own entry and no chat session.
await build({
  entryPoints: ['desktop/renderer/chat/document.scss'], bundle:true, minify:true,
  outfile:path.join(output, 'chat.css'),
});
const examplesBuild = await build({
  metafile: true,
  entryPoints: ["desktop/renderer/chat/ui-examples-main.tsx"],
  bundle: true,
  format: "iife",
  platform: "browser",
  jsx: "automatic",
  define: { "process.env.NODE_ENV": '"production"', PORTAL_DESKTOP_HOME_DEV: JSON.stringify(useDevHome(process.argv.includes('--development'))) },
  minify: true,
  outfile: path.join(output, "ui-examples.js"),
});
// The inline conversation shares the shell document. Map document selectors and
// width breakpoints to the conversation panel, leaving the standalone Web CSS intact.
const css = postcss.parse(await readFile(path.join(output, 'chat.css'), 'utf8'));
css.walkRules(rule => {
  rule.selector = rule.selector.replace(/:root|#root\b|(?<![\w.-])(?:html|body)(?![\w-])/g, ':scope');
});
css.walkDecls(decl => { decl.value = decl.value.replace(/(\d)vw\b/g, '$1cqi'); });
css.walkAtRules('media', rule => {
  // A comma joins alternatives. Keep height and device conditions on the window.
  const queries = postcss.list.comma(rule.params);
  const media = [];
  for (const query of queries) {
    if (/^\((?:max|min)-width:[^()]+\)$/.test(query))
      rule.cloneBefore({ name: 'container', params: 'conversation ' + query });
    else media.push(query);
  }
  if (!media.length) rule.remove();
  else if (media.length !== queries.length) rule.params = media.join(',');
});
await writeFile(path.join(output, 'desktop-chat.css'), '@scope (#chat-frame) {' + css.toString() + '}');
await copyFile("desktop/renderer/chat/ui-examples.html", path.join(output, "ui-examples.html"));
// Remove the retired DOM adapters from development and packaged public assets.
for (const asset of [
  "chat.html",
  "chat.js",
  "loom.html",
  "loom.css",
  "vendor.js",
  "chat-index.js",
  "chat-activity.js",
  "chat-scene.js",
])
  await rm(path.join(output, asset), { force: true });
await copyFile(
  "node_modules/highlight.js/styles/github-dark.min.css",
  path.join(output, "highlight.css"),
);
await writeThirdPartyLicenses(
  path.join(output, "THIRD-PARTY-LICENSES.txt"),
  [...Object.keys(examplesBuild.metafile.inputs), ...Object.keys(pptxBuild.metafile.inputs), 'node_modules/pdfjs-dist/build/pdf.mjs', 'node_modules/exceljs/dist/exceljs.min.js'],
);
console.log("Built React chat assets in desktop/generated.");
await build({
  entryPoints: ["desktop/renderer/chat/client-context.ts"], bundle: true,
  format: "iife", platform: "browser", minify: true,
  outfile: path.join(output, "client-context.js"),
});
await writeFile(path.join(output, "client-context.html"), '<!doctype html><meta charset="utf-8"><script src="client-context.js"></script>');

await build({
  entryPoints: ['desktop/renderer/chat/history/legacy-storage.ts'], bundle: true,
  format: 'iife', platform: 'browser', minify: true,
  outfile: path.join(output, 'legacy-storage.js'),
});
await writeFile(path.join(output, "client-context-host.html"), '<!doctype html><meta charset="utf-8"><script src="client-context.js"></script>');

await copyFile('web/public/iui-runtime.html', path.join(output, 'iui-runtime.html'));
