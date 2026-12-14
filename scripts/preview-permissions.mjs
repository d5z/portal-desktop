// Local-only visual fixture. No real connection, configuration writes or tool execution.
import { build } from './renderer-build.mjs';
import { createServer } from 'node:http';
const bundle = await build({ stdin: { resolveDir:process.cwd(), loader:'tsx', contents:`
import {createRoot} from 'react-dom/client';
import {useState} from 'react';
import {PermissionPicker} from './desktop/renderer/shared/components/permission-picker';
import {PermissionSettings,ToolApprovalDialog} from './desktop/renderer/app/components/permissions';
import {AppModel} from './desktop/renderer/app/models/app';
import {useModel} from './desktop/renderer/shared/hooks/use-model';
import './desktop/renderer/app/styles.scss';
let listener; let answer='';
const api={platform:'win32',snapshot:async()=>app.snapshot,setToolApprovalMode:async(id,permissionMode)=>{app.snapshot={...app.snapshot,settings:{...app.snapshot.settings,permissionMode}}},save:async settings=>({...app.snapshot,settings}),onToolApproval:fn=>{listener=fn;return()=>{}},toolApprovalPending:async()=>null,answerToolApproval:async(id,allow)=>{answer=allow?'已允许这一次':'已拒绝';listener(null);document.getElementById('outcome').textContent=answer;}};
const app=new AppModel(api); app.snapshot={settings:{permissionMode:'supervised',hasToken:true,being:'Willow',endpoint:'https://fixture.test'},portal:{phase:'stopped',logs:[]}};app.openPermissionSettings();
function Fixture(){useModel(app);const [dark,setDark]=useState(false);const [mode,setMode]=useState('supervised');return <><main style={{padding:48}}><h1>电脑操作权限</h1><p>本地界面预览 · 不执行真实操作</p><button onClick={()=>app.openPermissionSettings()}>快捷权限设置</button><button onClick={()=>listener({id:'fixture',livePermissionMode:true,title:'工具操作审批',message:'允许 portal_exec 执行这一次操作？',detail:'Windows 沙箱 · 仅授权工作区 · 禁止网络\\n\\n'+JSON.stringify({tool:'portal_exec',arguments:{command:'pnpm test',workdir:'D:\\\\projects\\\\town'},scene:'代码审查 · 子代理'},null,2),expiresAt:Date.now()+120000})}>触发审批</button><button onClick={()=>{document.documentElement.dataset.theme=dark?'light':'dark';setDark(!dark)}}>切换主题</button><section style={{maxWidth:520,marginTop:24}}><h2>权限选择器</h2><PermissionPicker value={mode} onChange={setMode}/></section><p id="outcome"/></main><PermissionSettings app={app}/><ToolApprovalDialog app={app}/></>};createRoot(document.getElementById('root')).render(<Fixture/>);
` }, bundle:true, write:false, outdir:'/fixture', jsx:'automatic', define:{'process.env.NODE_ENV':'"production"'} });
const server=createServer((req,res)=>{const js=req.url==='/app.js',css=req.url==='/app.css';res.setHeader('content-type',js?'text/javascript':css?'text/css':'text/html; charset=utf-8');res.end(js||css?bundle.outputFiles.find(f=>f.path.endsWith(js?'.js':'.css')).contents:'<!doctype html><html lang="zh-CN"><meta charset="utf-8"><link rel="stylesheet" href="/app.css"><div id="root"></div><script src="/app.js"></script></html>');});
server.listen(0,'127.0.0.1',()=>console.log(`Permissions preview: http://127.0.0.1:${server.address().port}`));
