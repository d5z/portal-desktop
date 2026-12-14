import { webFiles } from "./build-web.mjs";
import { create } from "tar";
// Vite cleans public/ only. Keep local configuration and old files out of the release.
await create(
  { gzip: true, strict: true, file: "out/town-web.tar.gz", cwd: "out/web", prefix: "web" },
  webFiles,
);
console.log("Standalone deployment archive: out/town-web.tar.gz");
