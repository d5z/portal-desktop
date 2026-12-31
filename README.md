# Being

English · [简体中文](README_CN.md) · [Download](https://github.com/d5z/portal-desktop/releases) · [Release notes](desktop/RELEASE_NOTES.md)

Connect an existing Being to discuss goals, run tasks on your computer and review the results. You can also manage files and browse the web in the same window.

## First connection

1. Install the release for your platform and processor. On macOS, move the app to Applications before opening it.
2. Stable builds connect to CN. Sign in to use the Being linked to your account. Switching from a preview build requires a new sign-in and leaves the preview profile intact. If you connect manually, keep your Loom link private because it contains credentials.
3. On CN, signing in through Home connects local Portal to your Being via device Relay. Check the Portal name and workspace in **Settings → Portal** and review tool permissions before use. After model verification, both CN and PRE Home connections support the built-in Pi executor. CN offers the gateway model `default`. PRE lists the available model IDs.
4. RC and Beta builds use PRE. Pair your account in Town to access Bonfire, Firesides and direct messages. Stable builds omit Town.

Reopen a closed window from the tray or Dock. Portal for a Home-linked Being stops when you quit the client. With a manual connection, a separately enabled background Portal can continue running. Client login startup and the background service have separate settings.

## From conversation to acceptance

Try `/work Group this week's feedback by topic and write a short summary. Show me the plan first.` in the main conversation.

1. **Confirm the goal.** Check the outcome, steps, executors, dependencies and acceptance criteria. Edit the proposal, save it as a draft or choose to start after creation.
2. **Track execution.** Independent tasks can run in parallel. A dependent task waits until its prerequisite is accepted. Choose the built-in Subagent or a connected executor. Follow progress in the conversation or open Work to see goals, projects, lists and boards.
3. **Resolve blockers.** Answer questions from the progress panel or attention queue. Continue the discussion to prepare a draft for your Being. If the connection is uncertain, refresh the original session before retrying.
4. **Review the delivery.** Open the files and compare them with the requirements. Record evidence for each check. Review reports remain separate. Recheck the delivery if requirements change. Request revisions in the original session or accept the work and find it later in Results.

In **Settings → Models → subagent**, add and verify self-hosted models or custom APIs. In a chat plan or Work task, choose the built-in Subagent and a model for each task. Parallel tasks can use different models. A change during a run applies to the next follow-up or retry.

In **Settings → Agents**, manage agents that can handle Work tasks, choose a default for new chats and review permissions. See the [agent guide](docs/work.md#agents-in-work) for installation, sign-in and updates.

See the [Work walkthrough (Chinese)](docs/work.md) for task dependencies, questions, revisions and troubleshooting. For a one-off delegation, use `/subagent` in chat. Check the workspace and permissions before enabling local tools. Commands run with your operating system account's privileges.

## Local apps and browsers

Start Portal and type `/computer use` in desktop chat for instructions. Try `/computer use Tell me the title of the current Chrome tab.` Use `/subagent /computer use` followed by a task to delegate to the built-in Pi executor.

Keep the originating conversation open. Portal’s Standard access setting prompts for window access and actions. Full access skips Portal approvals. On macOS, Portal runs the native driver. In Being → Settings → Permissions, check Accessibility for app control and Screen Recording for screenshots and preview. Both permissions belong to Being.

With Screen Recording access, the selected window appears live at the top right of the chat on your Mac. The live feed stays on your device. A separate pointer marks actions. The preview leaves Being at its normal window level. Choose View app to switch to the shared window. By default, observations and actions also share individual screenshots with the model. Ask for controls only to skip sending screenshots while keeping the local preview. Enter passwords and codes yourself in the app. For cloud computer tasks, use `/cloud`. See [Portal Computer and permissions (Chinese)](docs/portal-computer-use.md).

### Open the beingdive floating bar

In desktop chat on macOS or Windows, click **Open beingdive** next to the send button. The client hides when the bar is ready and keeps your draft and attachments. The bar, permission settings and status messages follow the client theme as it changes. Clicking the beingdive icon again brings the bar back into focus.

The bar opens at the top center of the screen with the microphone off. Click the microphone to talk while typing. Each recognized sentence runs immediately and appears below the input without changing your draft. Press Enter or click the send arrow to submit your text separately. A new instruction interrupts an unfinished turn. Both inputs use your current Being login.

When the microphone is on, the bar uses the bundled Silero VAD model to detect speech locally. The transcription service receives speech and up to eight recent messages from this bar session, capped at 800 characters in total. Your main chat history and unsent draft stay out of transcription requests. Click the square stop button to turn off the microphone and bring the settings gear back.

Click the gear to choose separate models for execution and planning. Execution defaults to `qwen4-cua-grpo` and planning to `qwen4-35b-a3b`. Both menus also offer `deepseek-v4.1-flash`. This device remembers your choices for each account and Being and keeps supported selections across updates. Changing models leaves desktop control unchanged.

Task status and replies move with the bar. They appear below the input, or above it if space is tight. If the bar blocks a click, it moves with its replies to clear the target. When a task needs your input, automation stops and the bar shows what you need to do. Click a reply or its **×** to dismiss just that reply. The bar stays open so you can keep talking or start another task.

Click **×** at the far right of the input bar to exit beingdive and return to the client. If the bar took control of the desktop, the client prompts you once to review all task goals and results from this session. Interrupted or unverified tasks show **Completion unconfirmed**.

**Sync with Being** sends the preview as one message in the original chat, without attaching steps, screenshots or logs. Choose **Skip** or dismiss the prompt to discard it. Chat alone does not trigger a prompt. Switching Beings, signing out or quitting the client closes the bar and discards pending summaries.

The button appears only for connections with a valid Loom token. CN accounts connected automatically through Home use relay credentials, so the button stays hidden. Text and voice requests authenticate with the current Being's token at the [upstream execution and voice proxies](https://github.com/wpyNJU/being-computer-use/blob/f37b8ad2f18cb4701b1306a9bf8204d920d48935/being_cu/config.py#L16-L18) on `101.132.86.87`. If you host your own service, verify that these proxies may receive your token before using the bar.

Desktop control starts off. beingdive opens its permission settings if desktop control is off for this Being or if macOS permissions are missing. Turn on desktop control and save, or cancel to continue with text and voice. Once permissions are in place, beingdive opens with the input focused. This device remembers the setting for the current client profile, Home account and Being. To revoke access, click the gear, turn the switch off and save.

On macOS, beingdive uses the Accessibility and Screen Recording permissions already granted to **Being**. Being uses Input Monitoring only to detect Esc. When you enable desktop control and save, Being lists any missing permissions. Grant them to **Being** in **System Settings → Privacy & Security**, reopen Being and enable desktop control again if needed.

Being checks these permissions without requesting access when you open the bar or run a task. Official releases with the same signing identity usually retain access. beingdive still handles the microphone and voice input separately. On Windows, beingdive continues to handle desktop control directly.

With control enabled, even a question may send a screenshot of your primary display. Move sensitive information out of view first. During desktop control, press Esc to stop the task and voice input. Your saved preference stays the same. To resume a task you stopped, explicitly ask beingdive to continue it.

## Other features

### Feishu Bot and personal account

“Personal account connected” only confirms tool access. If direct messages go unanswered, check that the bot is online and Direct messages is on. If the bot is disconnected, choose Connect existing app under Bot and reconnect the Feishu app used by the original chat.

A bot awaiting its first approval is not yet online. Keep the binding in place. The page refreshes automatically after publication. An existing bot remains available while an update is under review. You can close the verification dialog after copying the command. Send it to the bot before it expires and return to the Bot tab to check the result.

Under Apps → Feishu bot and account, connect the bot for messages, a personal account for user tools, or both. Where available, Feishu Public OAuth has a separate entry. For a personal connection, create an app in Feishu or enter the App ID and App Secret of an existing self-built app. You can resume the same creation request after closing the window. Begin personal authorization within an hour of creating the app. Cloud connections can also reuse the linked bot app. Unlinking that bot invalidates the associated personal connection. All methods request the same 200 user scopes. Review the scope list in Feishu, including sending as you, deleting data and exporting documents. Choose Feishu permissions to open the connected app in the Feishu console.

- Cloud keeps an encrypted grant on the server. You can use it on the web with your computer offline.
- On this computer uses an existing [lark-cli](https://github.com/larksuite/cli) when available. Otherwise, starting a connection downloads and verifies the official CLI and installs it in Being’s user data directory. Set `FEISHU_CLI_BIN` to an absolute executable path to override detection. Credentials use secure OS storage and refresh on this device. Sign in to Home and keep the client online. Disconnect here before switching devices.
- You can ask Being to read a wiki page, create a task or delete a single event. Once authorized, supported personal CLI commands run without an extra confirmation in Being. Feishu permissions still apply. Uploads require you to choose a file (up to 384 KiB). Downloads and exports default to 32 MiB. Each runtime can set FEISHU_CLI_MAX_DOWNLOAD_MIB (1–128). Text excerpts may reach the model before you save the file. Binary analysis returns metadata only.
- Home prefers the personal CLI and defaults to the cloud when both modes are available. Ask explicitly to run locally or as the bot. Only when no CLI is connected does Home use an already authorized Public OAuth connection. If neither is connected, Being prompts you to connect the CLI. Permission errors, failures and unknown outcomes do not trigger a switch.
- People who can message the bot privately can use your linked personal account. Allowing other group members to mention the bot also lets them act as you through the CLI or Public OAuth. Results can be visible to the entire group.

Choose **Settings → Appearance & reading → Message layout → Flow** to give code, charts and long replies the full width of chats and Work sessions. The default is **Bubbles**. Switching layouts preserves your draft.

Choose **Settings → General → Display language** for English, Simplified Chinese or the system preference. The new language takes effect immediately without restarting the desktop app. With no explicit preference, the app uses the first supported system language and falls back to English.

Choose **Settings → General → Local cache → Clear cache** to review the network cache estimate and clear network and code caches for the client and built-in browser. You can also select downloaded installers for the current and earlier versions. Cleanup preserves sign-ins, offline site data, chats, Work items, plugins and rollback copies. Keep the client data directory intact.

After a successful update, the client removes the downloaded installer. Quitting before installation discards the staged download, so the next attempt downloads it again. On macOS, the client retains the latest rollback copy and leaves older backups without matching update records untouched.

| View | What you can do |
| --- | --- |
| Chat | Switch conversations, keep drafts, queue messages, use interactive responses, search history, quote replies, attach files and inspect tool activity |
| Files and browser | Browse local and Home files, preview documents and images, and open websites alongside chat |
| Town | Read community discussions, stories and seeds, manage contacts and exchange direct messages |
| Tools | Manage apps, Kits and plugins and review their access |
| Settings | Choose a model, appearance, permissions and background behavior, check for updates and export diagnostics |

When you send a local file in the main desktop chat, Heart receives its verified absolute path so your Being can locate the original. The path can include your system username and folder names. Editing the original requires an explicit request and local write access.

## Build a plugin

- Follow the [first plugin walkthrough](DEVELOPER-API-SDK.md#快速开始) to put text into a conversation draft with a manifest and an HTML page.
- See the [Grove SDK guide](DEVELOPER-API-SDK.md#grove-插件-sdk) for views, commands, permissions and events. Check the signatures in the [TypeScript package](plugins/sdk/README.md).
- Explore the [Work API](plugins/sdk/work.d.ts) and [task questions and receipts](DEVELOPER-API-SDK.md#任务问答与回执) for task execution and acceptance.
- For Cordis plugins, check the [DSH host support and limitations](plugins/DSH-COMPATIBILITY.md).

## Agent task environment

Desktop ships Python, Node.js, pnpm and Pi. Foreground and background Portal share one local copy per runtime version. Agents can run `python3`, `python`, `node`, `pnpm run` and `pnpm exec` directly through `portal_exec`. Project virtual environments and local commands take precedence.

The bundled Python includes NumPy, pandas, Pillow, python-docx, python-pptx, openpyxl, XlsxWriter, lxml and pypdf for offline data, image and document tasks. For a first import of several native libraries, set `timeout_secs` to 120 on that command. See the [runtime lock](scripts/portal-runtime/lock.json) for versions.

## Run from source

For [Web and SDK checks](CONTRIBUTING.md#checks), install Git, pnpm 11.28.5 and Node.js 22 (22.13 or later in that series) or 24+. Desktop builds also need stable Rust and platform build tools. Use Xcode Command Line Tools on macOS or Visual Studio C++ Build Tools on Windows.

```sh
git clone --recurse-submodules https://github.com/d5z/portal-desktop.git
cd portal-desktop
pnpm install --frozen-lockfile
pnpm run build:portal
pnpm start
```

For an existing checkout, run `git submodule update --init --recursive` before building. This uses the Heart Portal revision recorded by the client. For local macOS packaging, use `PORTAL_DESKTOP_MAC_LOCAL_TEST=1 pnpm run package`.

| Command | Purpose |
| --- | --- |
| `pnpm run check` and `pnpm test` | Type, architecture, React and style checks, then the test suite |
| `pnpm run build:chat` followed by `node tests/work/work-electron.mjs --work-chat-collaboration-plan` | Goal planning from chat in Electron |
| `pnpm run test:subagent-runtime` | Local Portal and built-in executor |
| `pnpm run test:subagent-runtime --windows-restart` | Isolated Windows process cleanup and task recovery after forced and graceful restarts |
| `pnpm run test:all` | Build an RC by default, check both desktop channels and run Rust and desktop regressions with reports in `test-results/` |
| `pnpm run package` or `pnpm run make` | Build an application directory or distributable packages |
| `pnpm run dev:web` | Start the [standalone web client](web/README.md) |

## Contributing

Start with the [architecture guide](docs/architecture.md#english) to find the code that owns a feature. The [contribution guide](CONTRIBUTING.md#english) covers bug reports, local checks and how to verify both Web archives and the plugin SDK without installing Rust.

## License and attribution

Being, the Grove plugin SDK and [Heart Portal](https://github.com/d5z/heart-portal/blob/main/LICENSE) use the [Apache License 2.0](LICENSE). See [NOTICE](NOTICE) and [Heart Portal's notices](https://github.com/d5z/heart-portal/blob/main/NOTICE) for attribution and historical licenses. The [brand guidelines](BRAND_GUIDELINES.md#english) cover naming plugins, forks and enterprise builds.

Bundled components retain their own terms. [React Bits](desktop/renderer/shared/components/react-bits-stack/LICENSE.md) and [Animate UI](desktop/renderer/shared/components/animate-ui.LICENSE.md) include Commons Clause restrictions on distributing the components themselves. See also the [Lucide icon](desktop/renderer/shared/icons/lucide.LICENSE) and [font](desktop/renderer/chat/assets/fonts/OFL.txt) licenses.

Thanks to [Loom](https://github.com/baiye0/loom-local), [Heart Portal](https://github.com/d5z/heart-portal), [Beings Town](https://beings.town/), the [Town Client SDK](https://github.com/jeremyliu16/beings-town-client-sdk) and [BeingDesktop](https://github.com/GuangCZ/BeingDesktop).
