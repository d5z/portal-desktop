import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const installed = spawnSync('dotnet', ['--list-sdks'], { encoding: 'utf8' });
const sdk = installed.status === 0 ? installed.stdout.trim().split('\n').at(-1)?.match(/^([\d.]+) \[(.+)\]/) : null;

test('the native Windows adapter compiles as C# 5 and normalizes only supported modifier aliases', { skip: !sdk }, async () => {
  const source = await readFile('scripts/portal-computer/windows.ps1', 'utf8');
  const native = /-TypeDefinition @'\r?\n([\s\S]*?)\r?\n'@/.exec(source)?.[1];
  assert.ok(native);
  const directory = await mkdtemp(path.join(os.tmpdir(), 'portal-window-compile-'));
  try {
    const compiler = path.join(sdk[2], sdk[1], 'Roslyn/bincore/csc.dll');
    const packs = path.join(sdk[2], '..', 'packs/Microsoft.NETCore.App.Ref');
    const version = (await readdir(packs)).sort((a, b) => a.localeCompare(b, undefined, { numeric: true })).at(-1);
    const frameworks = path.join(packs, version, 'ref');
    const references = path.join(frameworks, (await readdir(frameworks)).at(-1));
    await writeFile(path.join(directory, 'native.cs'), native);
    await writeFile(path.join(directory, 'drawing.cs'), `
using System; using System.IO;
namespace System.Windows.Automation {
 public sealed class ClientSideProviderDescription {}
 public static class ClientSettings {public static void RegisterClientSideProviders(ClientSideProviderDescription[] providers){}}
}
namespace System.Drawing {
 public sealed class Bitmap:IDisposable {
  public Bitmap(int w,int h,Imaging.PixelFormat f){} public Bitmap(Bitmap b,int w,int h){}
  public Color GetPixel(int x,int y){return Color.Black;} public void Save(Stream s,Imaging.ImageCodecInfo c,Imaging.EncoderParameters p){} public void Save(Stream s,Imaging.ImageFormat f){} public void Dispose(){}
 }
 public sealed class Graphics:IDisposable {
  public static Graphics FromImage(Bitmap b){return new Graphics();} public void Clear(Color c){}
  public IntPtr GetHdc(){return IntPtr.Zero;} public void ReleaseHdc(IntPtr dc){} public void Dispose(){}
 }
}
namespace System.Drawing.Imaging {
 public sealed class ImageFormat {public static ImageFormat Png=new ImageFormat();}
 public enum PixelFormat{Format24bppRgb}
 public sealed class ImageCodecInfo {public string MimeType; public static ImageCodecInfo[] GetImageEncoders(){return new ImageCodecInfo[0];}}
 public sealed class Encoder {public static Encoder Quality=new Encoder();}
 public sealed class EncoderParameter {public EncoderParameter(Encoder e,long value){}}
 public sealed class EncoderParameters:IDisposable {public EncoderParameter[] Param;public EncoderParameters(int size){Param=new EncoderParameter[size];}public void Dispose(){}}
}`);
    const files = (await readdir(references)).filter(file => file.endsWith('.dll')).map(file => '/reference:' + path.join(references, file));
    execFileSync('dotnet', [compiler, '/nologo', '/langversion:5', '/nostdlib+', '/target:library', '/out:' + path.join(directory, 'native.dll'), ...files,
      path.join(directory, 'drawing.cs'), path.join(directory, 'native.cs')], { encoding: 'utf8', timeout: 30000 });
    await writeFile(path.join(directory, 'aliases.cs'), `
using System;
public static class TestAliases {
 public static void Main() {
  string[] input = {"CmdOrCtrl+A", "CTRL+A", "Control+A", "CommandOrControl+A", "CommandOrCtrl+A", " Ctrl + Shift + Z ", "Win+A", "Cmd+A"};
  string[] expected = {"ctrl+a", "ctrl+a", "ctrl+a", "ctrl+a", "ctrl+a", "ctrl+shift+z", "win+a", "cmd+a"};
  for (int i=0;i<input.Length;i++) if (PortalWindow.NormalizeHotkey(input[i])!=expected[i]) throw new Exception(input[i]);
  if (PortalWindow.NormalizeHotkey(null)!="") throw new Exception("null");
  if (PortalWindow.CaptureScale(4096,2048,1024,0.5)!=0.25 ||
      PortalWindow.CaptureScale(1000,2000,4096,0.5)!=0.5 ||
      PortalWindow.CaptureScale(1000,1000,2048,4)!=1) throw new Exception("screenshot dimensions");
  if (!PortalWindow.IsControlClass("WindowsForms10.EDIT.app.0.1", "Edit") || !PortalWindow.IsControlClass("RICHEDIT50W", "Edit") || !PortalWindow.IsControlClass("WindowsForms10.BUTTON.app.0.1", "Button") || PortalWindow.IsControlClass("NotAnEdit", "Edit") || PortalWindow.IsControlClass("ComboBoxEx32", "ComboBox")) throw new Exception("native control classes");
  Console.WriteLine("modifier aliases passed");
 }
}`);
    await writeFile(path.join(directory, 'aliases.runtimeconfig.json'), JSON.stringify({ runtimeOptions: {
      tfm: path.basename(references), framework: { name: 'Microsoft.NETCore.App', version }, rollForward: 'LatestPatch',
    } }));
    execFileSync('dotnet', [compiler, '/nologo', '/langversion:5', '/nostdlib+', '/target:exe', '/out:' + path.join(directory, 'aliases.dll'),
      ...files, '/reference:' + path.join(directory, 'native.dll'), path.join(directory, 'aliases.cs')], { encoding: 'utf8', timeout: 30000 });
    assert.match(execFileSync('dotnet', [path.join(directory, 'aliases.dll')], { encoding: 'utf8', timeout: 10000 }), /modifier aliases passed/);
  } finally { await rm(directory, { recursive: true, force: true }); }
});
