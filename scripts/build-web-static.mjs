import { build } from "vite";
import { tmpdir } from "node:os";
import { copyFile, mkdtemp, writeFile } from "node:fs/promises";
import path from "node:path";
import { writeWebLicenses } from "./third-party-licenses.mjs";

const environment = process.env.WEB_DEPLOY_ENV;
if (environment !== undefined && !["dev", "pre", "cn"].includes(environment))
  throw Error("Invalid WEB_DEPLOY_ENV");
// Keep each deployment separate from previews and generic static packages.
const preview = process.argv.includes("--local-preview");
export const output = preview
  ? await mkdtemp(path.join(tmpdir(), "being-web-cn-"))
  : path.resolve(environment ? "out/web-static-" + environment : "out/web-static");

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
const portalFields = [
  "PORTAL_WEB_PUBLIC_URL", "WEB_HOME_API_URL", "BEING_HOME_BASE_URL",
  "WEB_OAUTH_ISSUER", "PORTAL_WEB_CLIENT_ID",
];
if (portalFields.some(key => process.env[key]) && !portalFields.every(key => process.env[key]))
  throw Error("Incomplete Portal Web configuration");
const result = await build({
  configFile: path.resolve("vite.web.config.mjs"),
  build: { outDir: output },
});
await writeFile(
  path.join(output, "web-config.json"),
  JSON.stringify({
    mode: "static",
    environment,
    apiBase,
    // Explicitly empty in a Portal profile means no Town for this environment.
    townOrigin: process.env.PORTAL_WEB_PUBLIC_URL && process.env.WEB_TOWN_ORIGIN === ""
      ? null
      : process.env.WEB_TOWN_ORIGIN || undefined,
    homeApi: process.env.WEB_HOME_API_URL,
    issuer: process.env.WEB_OAUTH_ISSUER,
    portalBase: process.env.PORTAL_WEB_PUBLIC_URL,
    accountBase: process.env.BEING_HOME_BASE_URL,
    clientId: process.env.PORTAL_WEB_CLIENT_ID,
  }, null, 2) + "\n",
);
await copyFile("web/being-home-login.md", path.join(output, "being-home-login.md"));
await copyFile("web/README.md", path.join(output, "DEPLOY.md"));
await writeWebLicenses(output, result);
console.log("Static files ready in", output);
if (!apiBase && process.env.WEB_TOWN_ORIGIN !== "")
  console.log(
    "Town pairing connects directly by default, without a connection precheck.",
  );
