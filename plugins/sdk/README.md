# Town Plugin SDK 1.11.0

TypeScript types for the host-injected `window.grove`. This package has no runtime and is not published to npm. It includes the [Apache-2.0 license](LICENSE) and [attribution notices](NOTICE). Keep both files when vendoring the SDK.

From your plugin project, install this directory or a `pnpm pack` tarball:

```sh
pnpm add -D /path/to/Town-Client/plugins/sdk
```

For standalone CI, vendor a fixed copy inside the plugin repository and depend on `file:vendor/grove-plugin-sdk`, as [Starmap](https://github.com/chunqing-liu/starmap) does. Commit the lockfile.

All APIs, permissions, minimum versions, examples and publishing instructions are maintained in the [developer guide](https://github.com/d5z/portal-desktop/blob/main/DEVELOPER-API-SDK.md#grove-插件-sdk). The type contract is [index.d.ts](index.d.ts).

## Bundled plugins

Keep the `id` in `desktop.plugin.json` stable across releases. The desktop client uses it to match upgrades and retain plugin data and settings.

To ship a plugin with the desktop client, add its manifest ID and source directory to the [bundled plugin list](https://github.com/d5z/portal-desktop/blob/main/desktop/main/plugins/bundled.ts). Forge copies these directories into the app. The host checks each bundled manifest against the registered ID. Selecting a release in the Tools library sends `POST beings://desktop/api/plugins/{id}` and requires user confirmation before installation or upgrade.

## Task dependencies

Set `minSdkVersion` to `1.11.0` when relying on prerequisite information from `grove.work.items.get(id)`. With `work.read`, `dependsOn` lists the prerequisite task IDs. When the task is configured to start after those prerequisites are accepted, `dependencyWakeupStatus` reports the rule’s status. The existing `wakeup.kind` values remain `task_done`, `children_done` and `at`.

## Work questions and delivery receipts

Set `minSdkVersion` to `1.10.0` if you use the following fields. Use `work.read` to retrieve `questions` from `grove.work.items.get(id)`. Use `work.write` for `grove.work.items.updateQuestion(id, input)`. The actions are `answer`, `defer` and `reopen`. A question’s `notification` tracks delivery of its answer. A result’s `portalCallback` tracks delivery of the result. Check the task stage and accepted result ID for acceptance.

See [Work contracts](work.d.ts) and the [question handling example](https://github.com/d5z/portal-desktop/blob/main/DEVELOPER-API-SDK.md#任务问答与回执).

## Earlier versions

SDK 1.4 adds opt-in plugin agent contracts and Being-scoped records through `grove.agent`. Plugin behavior is discovered through the existing authenticated Portal `@plugins` client command. It does not modify Being prompts, normal chat messages, or the core agent loop. See [agent.d.ts](agent.d.ts) and the developer guide.

SDK 1.5 adds clickable HTTP(S) links and `grove.ui.openExternal()` (`external.open` capability), plus unrestricted HTTP(S) API access (`network` capability). Use browser `fetch` for CORS-enabled endpoints or `grove.network.fetch()` for host requests without browser CORS restrictions. No domain allowlist is required.

Package 1.6 adds the DSH compatibility types in [dsh.d.ts](dsh.d.ts), also exported from the package root. DSH services use a Cordis Context.

Grove SDK 1.7 adds `grove.work` for reading the connected Being's goals, tasks, attention queue and paged results. Declare `work.read` and `minSdkVersion: "1.7.0"` in the manifest. Subscribe with `grove.work.onChange()`, then load the visible list again on each invalidation. See [the Work API types](work.d.ts) and the [Work example](https://github.com/d5z/portal-desktop/tree/main/plugins/work-example).

Grove SDK 1.8 adds `work.write` for creating and editing goals and tasks, linking registered projects and accepting a delivery. Declare `work.execute` to start a task and configure a dependency wake-up. Set `minSdkVersion: "1.8.0"` for these additions. Retain the original `requestId` to check an uncertain launch. When accepting a delivery, submit the result ID and task plan version that the user reviewed.

Grove SDK 1.9 adds `contributes.workView` for an enabled plugin to provide the Work surface. Declare `work.read` and `work.view` to receive Work links and report the current selection. The host can navigate to a source message or preview an archived delivery file. Declare `work.import` to show and update the current Being’s external session selection.

The DSH subset includes local commands, sidebar tabs, default shortcuts, Town scene navigation, settings navigation, host-selected OpenAI-compatible streaming text/image generation, image storage and credential resolution. Installed service providers take precedence. See [DSH compatibility](https://github.com/d5z/portal-desktop/blob/main/plugins/DSH-COMPATIBILITY.md) before depending on an API. The host types describe Town's supported subset; continue using the upstream DSH packages for Cordis Context augmentation.

Image references use Harness's `sha256:<64 lowercase hex>` identifier. Pass this ID unchanged to `attachments.imageHostPath`; the host resolves the local object path. The original dsh-pet attachment route is tested both immediately after upload and after a cold host restart.

Desktop helpers belong to plugins. Town implements the shared listener and authentication contracts (`webServer.host/protocol/port/getOrigin`, `connection.authenticatedUrl/requestRejection`) and Cordis disposal. A plugin may launch its own Electron or other native process using Node. Town never imports a specific plugin's internal main/preload modules, injects its private globals/environment variables, or implements its private HTTP routes. Helper runtime downloads, native IPC, OS permissions and process shutdown belong to that plugin. A helper that hardcodes a different application's URL scheme must be updated by its author to use the authenticated host URL.

Shortcut defaults are preserved. Collisions with Town's command palette or another plugin are reported in the catalog and management page; conflicted combinations are not dispatched or silently remapped. Theme selection only uses the public theme service and Town's own storage; plugin-owned startup state remains plugin-owned.

DSH surface layout: plugin settings stay inside Client Settings → Plugins, with official plugins first. Original settings expand within the list and share the client settings scroll area; Kit configuration links lead to this same settings category. There is no separate DeepSeek model configuration page. Right sidebar content receives the remaining height below the host toolbar and compatibility notice. A plugin may use `height: 100%; min-height: 0` and its own message-list scrolling; `rightbar` owner props report the measured content width as it changes. Fullscreen/restore keeps the mounted component and its draft state. Town's switch styling excludes plugin settings, sidebars, main panels and overlays so ordinary plugin checkboxes retain their own appearance. These are host layout conventions, not new plugin-specific APIs.

Default model selection checks the current Being model first. The present Being contract cannot perform stateless plugin generation, so Town falls back to the existing local subagent model. Chat Completions configurations are supported; unsupported protocols, disabled/missing configuration and OAuth-only credentials report an explicit reason. The renderer never receives the API key. Speech transcription remains an unavailable service placeholder in the desktop product. The legacy service-config types are retained for isolated host integrations; they do not expose another configuration UI.
