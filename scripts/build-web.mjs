import { build as bundle } from "esbuild";
import { build } from "vite";
import pkg from "../package.json" with { type: "json" };
import { copyFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { writeWebLicenses } from "./third-party-licenses.mjs";

const result = await build({ configFile: path.resolve("vite.web.config.mjs") });
const serverFiles = ["server.mjs", "proxy.mjs", "README.md", "being-home-login.md"];
for (const file of serverFiles)
  await copyFile(`web/${file}`, `out/web/${file}`);
const server = await bundle({
  metafile: true,
  entryPoints: ["web/portal-server.ts"],
  platform: "node",
  banner: { js: 'import { createRequire } from "node:module"; const require = createRequire(import.meta.url);' },
  format: "esm",
  bundle: true,
  outfile: "out/web/attachment-api.mjs",
});
serverFiles.push("attachment-api.mjs");
const licenses = await writeWebLicenses("out/web", result, Object.keys(server.metafile.inputs));
await writeFile(
  "out/web/package.json",
  JSON.stringify(
    {
      name: "beings-town-web",
      private: true,
      author: pkg.author,
      license: pkg.license,
      type: "module",
      scripts: { start: "node server.mjs" },
      engines: { node: ">=22.12" },
    },
    null,
    2,
  ) + "\n",
);
export const webFiles = ["public", "package.json", ...serverFiles, ...licenses];
console.log(
  "Standalone web build: out/web (no Electron, Rust or pnpm install needed to serve).",
);
