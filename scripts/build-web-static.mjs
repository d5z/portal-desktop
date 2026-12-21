import { build } from "vite";
import { copyFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { writeWebLicenses } from "./third-party-licenses.mjs";

let apiBase = process.env.WEB_STATIC_API_BASE || "";
if (apiBase) {
  const url = new URL(apiBase);
  if (
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  )
    throw new Error(
      "WEB_STATIC_API_BASE must be an HTTPS API gateway URL without credentials.",
    );
  apiBase = url.href.replace(/\/+$/, "");
}
const result = await build({
  configFile: path.resolve("vite.web.config.mjs"),
  build: { outDir: path.resolve("out/web-static") },
});
await writeFile(
  "out/web-static/web-config.json",
  JSON.stringify({ mode: "static", apiBase, townOrigin: process.env.WEB_TOWN_ORIGIN || undefined, directPortal: process.env.WEB_DIRECT_PORTAL === "1" || undefined, portalBase: process.env.PORTAL_WEB_PUBLIC_URL, accountBase: process.env.BEING_HOME_BASE_URL, clientId: process.env.PORTAL_WEB_CLIENT_ID }, null, 2) + "\n",
);
await copyFile("web/being-home-login.md", "out/web-static/being-home-login.md");
await copyFile("web/README.md", "out/web-static/DEPLOY.md");
await writeWebLicenses("out/web-static", result);
console.log(
  "Static files ready in out/web-static. Upload its contents to OSS.",
);
if (!apiBase)
  console.log(
    "Town pairing connects directly by default, without a connection precheck.",
  );
