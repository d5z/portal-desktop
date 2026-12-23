# Beings Town Web

网页版支持 Being 对话、附件、历史搜索、模型设置、Town 配对和社区内容。桌面端提供本机 Portal、执行器、托盘和本地工具管理。

## 本地联调 CN

在仓库根目录执行 `pnpm run dev:web:cn`。需要本机 Chrome。命令读取 [CN 公开配置](../deploy/web-cn.env)，把静态页面打包到临时目录。仅本次打开的独立浏览器会从本地加载官网 `/being-web/` 下的文件，地址栏保留登记的 HTTPS 地址。账号、OAuth 和 Home API 连接真实 CN 环境，所有业务操作会实际生效。无需修改 hosts、证书或线上网关。

窗口自动进入登录页。手动登录后检查回跳、会话恢复、账号资料和聊天加载。关闭该窗口结束联调。修改源码后重新运行命令。只检查匿名会话、静态资源与 OAuth 登录入口可运行 `pnpm run dev:web:cn --smoke`，该模式不提交账号凭据。两种模式都不会上传静态文件。

## Being 名称

Web 与 Desktop 从当前对话的 Heart 连接读取 `GET /api/status`，直接显示非空的 `being_name`（包括 `Being`），缺失或为空时兼容 `name`。确认收到本轮回复后重新读取名称，包括从历史补回的回复，不解析聊天正文。网关首次读取失败时，等待重连或手动刷新再重试。侧栏头像取名称首字，顶栏和资料卡显示名称。Home 会话需网关转发 `GET /v1/me/heart/chat/api/status`，不可用时保留档案名。显示名称不参与 Home 历史记录或会话路由。

## Home 服务端会话模式

Portal 模式下，静态构建和 Node 站点使用相同的五项公开配置。缺少任何一项均无法启动 Portal。完全不配置时可以独立连接 Loom。

| 构建变量 | web-config.json | 示例 |
|---|---|---|
| PORTAL_WEB_PUBLIC_URL | portalBase | https://www.example.test/work/ |
| WEB_HOME_API_URL | homeApi | https://api.example.test/ |
| BEING_HOME_BASE_URL | accountBase | https://account.example.test/ |
| WEB_OAUTH_ISSUER | issuer | https://id.example.test/oidc/ |
| PORTAL_WEB_CLIENT_ID | clientId | example-web |

站点和 API 使用同站 HTTPS。向 Home 登记完整站点前缀和客户端，向授权服务登记 API 下的 auth/session/callback。检查 issuer 下的 oauth2/auth 和 PKCE。账号链接走 accountBase，业务和会话走 homeApi。apiBase 仍用于 Town。页面启动查询服务端会话，不在浏览器存储 OAuth 令牌。

普通请求、模型与 SSE 均携带 Cookie 和登记客户端。敏感操作触发密码复核，完成后手动重试。云电脑内嵌只读画面需 computer:read，浏览器原生 WS 自动携带观看 Cookie，CSP 需允许 API 的 HTTPS 和 WSS。打开独立窗口还需 computer:connect，使用短效表单和 Home 确认。

本机用 `pnpm exec vitest run tests/web-unified.test.ts` 验证配置、OAuth、模型和流式请求。使用本机 Chrome 运行 `node tests/web-session-browser.mjs` 验证重启、复核与确认表单，运行 `node tests/web-computer-preview.mjs` 验证只读画面和会话撤销。切换时确保 HTML、静态资源和配置来自同一版本，回退时一起恢复。

## 页面布局

Web 按浏览器窗口宽度切换布局，平板分屏也遵循相同规则。

| 可用宽度 | 导航与对话 | Being Home |
| --- | --- | --- |
| ≤ 760px | 右滑或轻点左上角打开侧栏。顶部搜索，中间切换对话，底部点账号展开帮助和退出登录，设置按钮打开设置 | 全屏打开 |
| 761–1023px | 左侧导航和对话并排 | 右侧抽屉覆盖对话，点击外部或关闭按钮返回 |
| ≥ 1024px | 桌面三栏，右栏可收起 | 默认停靠在右侧 |

手机侧栏的发现区在新标签页打开种子花园、书架和 Grove 市集公开页面。暂不开放需要 Town 认证的卷轴、小镇社交、插件目录和配对设置。原有小镇链接在手机上显示对话页。宽度不足 1024px、高度不超过 480px 的触屏横窗也使用手机导航。

宽度达到 1024px 时，种子、卷轴、书架和 Grove 市集等页面与对话并排显示。点击标题旁的分栏按钮可收起或展开对话。旋转屏幕或调整窗口时沿用同一个聊天框架。主动打开详情或切换标签后，跨布局保留所选标签。手机设置页可点选分类，也可在内容区左滑进入下一项、右滑返回上一项。分类栏可横向滚动，输入框、滑块和横向滚动内容保留原有手势。

Portal 登录、回调和会话恢复见[登录与部署](being-home-login.md)。页面验证资格、开通进度和首次来信后进入聊天。点击信封卡片可以重读来信。

独立 Portal 登录后，在「设置 → Town」点击自动配对，Web 会通过当前会话向 Being 请求配对码，并向 Town 确认。配对凭据按站点、账号和 Being 分开保存，首次切换到此方式需要重新配对。

两种 Web 登录方式共用同一个对话入口和桌面端的消息卡片解析器。新增卡片时，在共享消息流注册渲染逻辑，在 Web 入口提供对应的浏览器能力。应用连接支持市场工具回执、独立安装链接和回复末尾单独一行的 `_connector_action_v1` 连接 JSON（也支持独立段落的 JSON 代码块）。识别后仅在展示层移除协议内容，原始消息保留。Portal 登录时，Web 在场景提示中携带与桌面端一致的 Home 应用工具入口。文本只能推荐当前环境的应用，连接前需要校验目录并由用户点击。重新授权和工具启用仍需工具回执。

Portal 模式使用当前账号和 Being 校验卡片。应用详情不可访问时保留刷新，身份匹配后可在 Home 核对应用，不推断连接状态。Home 需允许读取应用详情、连接器详情和授权状态，以及重新授权的预览、确认、推进和批量启用工具。工作区目录使用 `GET /v1/me/files`，预览与下载使用 `GET /v1/me/files/content`。静态站点直连 Home，需要两个接口允许站点来源、携带凭证及 `X-Being-Web-Client`、`X-Being-Expected-User` 请求头的跨域预检。缺少可信图片查询网关时只显示图片生成回执。

以下 Loom、附件和浏览器 Home 会话说明适用于独立 Loom 连接。未连接时只展示登录页。使用完整的 Loom 链接连接 Being，在「设置 → Town」中配对 Town。连接信息保存在当前浏览器的本地存储中。「退出登录」清除本站保存的 Being 连接并返回登录页。Town 配对和浏览器的 Home 会话独立管理。使用共享设备时，请在离开前解除配对、退出 Home 并清理站点数据。

在「设置 → 外观与阅读」开启「启用对话创建」后，点击对话标题可以新建、切换和移除对话。关闭开关仍可切换已有对话。目录仅保存在当前浏览器，刷新后回到主对话，不跨设备同步。聊天按 `scene_id` 区分，Portal 登录时未标记对话的旧消息归入主对话。移除只影响本地目录，不删除服务端消息。

聊天历史和待发送队列按 Being 地址隔离。如果在另一个标签页切换了 Being，旧聊天帧重新加载时不会用新连接发送原来的排队消息。请刷新整个页面以使用新连接。

在**设置 → 外观与阅读 → 消息布局**中选择「气泡」（默认）或「对话流」。对话流让回复铺满聊天区的可用宽度。切换时保留草稿，当前浏览器会记住选择。

在**设置 → 通用 → 界面语言**中选择简体中文、English 或跟随浏览器。默认按浏览器偏好顺序选择支持的语言，均不匹配时使用英文。浏览器将偏好保存在本站的 `town.language` 中。页面、聊天帧和同站点的其他标签页会立即同步，无需刷新，未发送的草稿会保留。桌面客户端独立保存偏好。

宽屏左栏顶部的 Being 头像可返回主对话，中间显示对话、搜索和已固定的入口。点击「更多功能」可固定或取消固定常用入口，固定顺序保存在当前浏览器。左下角菜单提供设置、对话与帮助和退出登录。点击菜单外部（包括聊天区）可收起菜单。「关于 Being」在「对话与帮助」中。设置以弹窗打开，可搜索分类，按 Esc 先清空搜索，再关闭弹窗。Web 不提供事项、本机 Portal 或悬浮输入。外观与阅读支持跟随系统、主题预设、自定义颜色和字体、导入导出、字号、思考过程和每次加载的历史条数。「设置 → 模型」按 Desktop 的连接能力分流。直连 Being 时通过 /api/llm/config、routes、models、keys 配置模型。Portal 登录时先验证账号和 Being，再读取 Home 的 `portal/api/v1/me/heart/chat/api/llm/config`。仅当接口返回可用配置时展示编辑器。Home 需支持同路径下的 config（GET、PATCH）、routes 和 models（GET）、keys（POST），静态站点还需要对应方法的跨域预检。每次写入前重新核对身份。本机 subagent 在桌面端配置，手机设置页隐藏此入口。应用通过当前登录方式访问 Home。

网页版与桌面端共用快捷键和默认明暗主题。浏览器未占用时，Ctrl/⌘ + F 搜索对话，Ctrl/⌘ + 1 回到主对话，Ctrl/⌘ + 逗号打开设置。

在「设置 → 键盘快捷键」点击键位即可录制，按 Esc 取消。触屏设备也可以先点选修饰键，再选择主键。键位旁的叉号取消绑定，回转箭头恢复单项默认值，搜索框旁的列表回转图标恢复全部默认值。灰色带锁键位由系统或插件管理，无法录制。

## Being Home、应用和云电脑

电脑端聊天顶栏左侧显示当前对话，有多个对话或开启新建功能时可展开切换。点击中央的 Being 名称可查看自主活动、切换当前对话的自主消息显示和自主醒来。全部对话模式下始终显示自主消息。手机端保留侧栏导航。

窗口宽度达到 1024 像素时，对话页默认显示左侧导航、中间对话和右侧 Being Home。点击对话右上角的人像按钮可以收起或重新打开右栏。较窄的窗口使用弹窗切换应用、资料库和云电脑。「设置 → 应用」仅显示云端应用。右栏「详情」显示当前对话和自主醒来状态，应用设置和模型设置在「配置」下，「资料库」提供最近文件、工作区目录、搜索、预览和下载。连接 Loom 后，应用页可以搜索云端应用、打开 Home 连接入口、查看已安装应用的账号和工具、搜索和切换工具。应用详情按账号展示工具，默认折叠并显示已启用数量。展开后可搜索工具名称和说明，单独切换或启用该账号全部已授权工具。开启写操作工具需要额外确认。有账号时，点击「断开」并确认会断开该应用的全部账号，停止相关工具调用，保留历史记录。其他账号管理仍在 Home 完成。云电脑页支持启动、停止和在新窗口打开桌面。浏览器需要允许此站点打开新窗口。

Portal 向 Home 的 `POST /auth/session/login` 提交 `return_to`，校验授权地址后跳转。回调由 Home 的 `/auth/session/callback` 处理。

云电脑使用 `/v1/me/computer` 下的业务接口。预览与控制分离，观看会话不会获得输入权限。

Being 返回的 `being.files` 文件卡片使用共享预览组件。浏览器需要登录与当前 Being 匹配的 Home 账号，并允许跨域读取文件。图片、音频、PDF、XLSX、PPTX、文本及代码按需加载，HTML 仅显示无脚本的静态预览。超过 8 MiB 的文件请在 Home 中打开。

聊天帧使用桌面端的消息样式和 Connector 回执解析。需要扫码、API Key、填写额外字段或复用已有账号时，卡片提示前往「设置 → 应用」。首次连接无需额外字段的 OAuth 应用时，点击卡片后由 Home 预览并确认连接，再打开服务商授权页。首次授权和重新授权都会在当前会话中复查状态，返回页面或关闭授权窗口时立即检查，等待回调或准备期间每 3 秒复查，最多 45 次，过期或离开会话即停止。聊天卡片不提供 Home 管理链接，也不会自动接管旧授权。重新授权仅限回执指定的原 OAuth2 账号。涉及接管旧授权的操作请在 Home 处理。图片生成状态查询仅为生产 Echo 连接启用，需浏览器能访问对应的 Being 图片网关。

通用 Web 会话模式下，点击云电脑小窗或右上角的放大图标即可在当前页面查看。宽屏支持聊天分屏和最大化，手机横竖屏均使用页内全屏。点关闭图标或按 Esc 收起，布局切换保留聊天草稿和观看连接。画面始终只读，只有点击「人工接管」才会打开独立窗口进行确认。

手动 Loom 模式使用浏览器已有的 Home 会话，不能读取 Electron 的登录凭据。要在页面内访问资料库、应用和云电脑，Home 需要支持浏览器会话访问 `/v1/me` 及其子资源，并允许部署站点的来源、带凭据的请求和所需的预检。跨站 Cookie 策略也可能阻止访问。登录后请刷新面板。无法核验当前 Being 时，页面提示重试，禁止在此直接操作账号和云电脑。Web 服务的 `WEB_ALLOWED_ORIGINS` 只影响自身代理。

## 发送附件

连接生产 Echo 时，开发服务器和独立服务通过 `/attachment-api/api/` 复用桌面端的上传、解析和消息回执。静态部署需将 `apiBase` 指向同步更新的独立服务，并配置 `WEB_ALLOWED_ORIGINS`。该服务会接收 Being 凭据并暂存上传文件，请仅使用受信任的服务，预留临时磁盘空间，允许流式响应和最长 330 秒的传输。单个文件上限 128 MiB，网关限制可能更低。只发附件或解析内容超出消息元数据容量时，Web 将解析资料放入历史兼容的消息正文，原文件通过附件引用关联。

无 API 服务的纯静态站点和自部署 Heart 继续通过原有 Base64 方式发送，单个文件上限 10 MiB。此时历史附件是否可恢复取决于 Heart 返回的数据。

## 运行网页版

从源码开发使用 Node.js 22（至少 22.13）或 24 及以上版本。在仓库根目录运行 `ELECTRON_SKIP_BINARY_DOWNLOAD=1 pnpm install --frozen-lockfile` 和 `pnpm run dev:web`，默认打开地址为 `http://127.0.0.1:5174`。也可运行 `pnpm run build:web` 后用 `pnpm run start:web` 联调，两个入口都按显式站点配置启动。已有桌面开发环境可直接运行第二条命令。

| 版本 | 构建命令 | 如何打开 |
| --- | --- | --- |
| 独立服务 | `pnpm run package:web` | 解压 `out/town-web.tar.gz`，进入 `web` 目录执行 `node server.mjs`，打开 `http://127.0.0.1:4174` |
| 静态网站 | `pnpm run package:web:static` | 将 `out/town-web-oss.zip` 解压到网站根目录或子目录，通过 HTTPS 打开 `index.html` |

## 部署配置

独立服务默认只监听本机，可在启动时用 `HOST` 和 `PORT` 修改。反向代理需保留站点的 Host 请求头并允许流式响应。未配置 Portal 的静态站点默认直连 Being 与 Town，目标服务需允许站点跨域访问。

| 变量 | 生效时间 | 用途 |
| --- | --- | --- |
| `WEB_TOWN_ORIGIN` | 服务启动 | Town 服务的源，默认 `https://beings.town`。仅使用协议、主机和端口 |
| `WEB_LOOM_ENDPOINT` | 服务启动 | 可选的 Loom 服务地址，可包含路径。浏览器连接的地址与 `/_web/config` 返回的地址匹配时使用转接 |
| `WEB_ALLOWED_ORIGINS` | 服务启动 | 允许跨域调用该服务的站点源，以逗号分隔，例如 `https://town.example.org`。不带路径或尾斜杠 |
| `WEB_STATIC_API_BASE` | 构建静态站点 | 指定 HTTPS 网关地址，例如 `https://api.example.org`。跨域部署时在网关允许静态站点的源 |

站点配置可被访问者读取。请勿将带有令牌的 Loom 链接写入环境变量或打包文件。上述服务地址不接受用户名、密码、查询参数或片段。

手机上点消息旁的「…」可以查看时间和复制消息。设置页直接显示六个分类，也可以通过搜索定位设置。横屏时保留子页返回按钮，收起重复的分类标题。应用详情支持搜索工具，开启写权限前仍需确认。手机上可以从设置页添加到主屏幕。浏览器回到前台后会重新检查对话进度。

本地开发服务器运行时，可单独执行 `node tests/web-home-browser.mjs`。需要 Playwright 的 Chromium、Firefox、WebKit 浏览器。脚本拦截 Loom 和 Home 请求，检查对话、连接卡、写权限确认、云电脑跳转、账号隔离、窄屏输入、六个设置分类和应用工具开关。真实登录、授权及远程桌面需要在已配置的部署环境另行验证。

## 分发与署名

网页版采用 Apache-2.0 许可。两种发行包的根目录均包含 `LICENSE`、`NOTICE` 和第三方许可文件。重新打包或部署静态站点时请保留这些文件。自定义版本建议标明维护方和支持渠道。

### 应用和插件

独立登录使用 Home Web 会话和当前账号，先核对 /v1/me 的 user.id 和 being.being_id。工具授权使用 being.id 作为 being_profile_id。Home 需要开放 /v1/me 下的 app-catalog、kit-installations、详情、being-access 和 connector-tools。读操作用 GET，工具开关用 PUT。断开时先 POST `kit-installations/{id}/actions` 提交卸载，回读确认已移除后再 POST `kit-releases/{release_id}/connector-accounts/{connection_id}/remove` 移除账号。具体方法见 web/app-routes.ts。静态网关需同步允许这些路径并保留来源和账号校验。

目录和安装列表分别处理 404，保留另一条接口返回的内容。搜索和分页统一使用 app-catalog。目录返回 404 时，「全部」下方另列 Grove 公开应用与工具，不推断安装或授权状态。插件页只展示 Grove 公开插件。扫描本机、安装本地应用、导入和运行插件需要桌面客户端。

已有本机 5174 开发服务时，独立执行 `node tests/web-app-settings-browser.mjs` 使用 Chrome 和模拟 Home 响应测试桌面及手机布局、工具授权和部分接口缺失。协议和共享组件测试见 `node --test tests/web-app-settings.mjs`。

### 窄屏设置导航

Web 在 720px 及以下使用单行分类栏，先收紧按钮间距，文字仍放不下时仅分类栏横向滚动。切换分类、调整窗口或改变字号时保持选中项可见。分类栏将“外观与阅读”和“键盘快捷键”简写为“外观”和“快捷键”，搜索和页面标题保留全称。更宽的窗口沿用侧栏。通用页合并语言和自主唤醒，设备安装完成后快捷访问只展示安装状态。

## 静态发布

发布命令读取对应的 `deploy/web-<环境>.env`，按环境设置 Home、用户中心、OIDC issuer 和 Town。旧的 prod 命令和标签已停用。每台机器单独配置 `/srv/being-web/current` 和 [Caddy 静态路由](../deploy/being-web.caddy)，证书由 Caddy 管理。

| 命令 | GitLab 受保护标签 | 站点与客户端 | SSH 目标变量 |
|---|---|---|---|
| `pnpm run deploy:web:dev` | `web-dev-*` | `WEB_DEV_PUBLIC_URL`、`WEB_DEV_CLIENT_ID` | `WEB_DEV_DEPLOY_TARGET` |
| `pnpm run deploy:web:pre` | `web-pre-*` | `WEB_PRE_PUBLIC_URL`、`WEB_PRE_CLIENT_ID` | `WEB_PRE_DEPLOY_TARGET` |
| `pnpm run deploy:web:cn` | `web-cn-*` | `https://www.meetbeing.com/being-web/`、`being-web-cn` | `WEB_CN_DEPLOY_TARGET` |

站点必须是 Home 已登记的同站 HTTPS 地址，路径为 `/being-web/`。为每个环境设置独立的 SSH 目标（`user@host`）。GitLab 按 `being-web-dev`、`being-web-pre`、`being-web-cn` 分别配置受保护的变量和文件变量 `WEB_SSH_PRIVATE_KEY`、`WEB_SSH_KNOWN_HOSTS`。不要将机器凭据提交到仓库。CN 的 Portal 配置显式留空 `WEB_TOWN_ORIGIN`，关闭 Town 连接，避免访问 PRE。

本地核对主机、站点和 API 后输入 DEV、PRE 或 CN 确认。GitLab 只允许手动发布对应环境的受保护标签。脚本检查匿名会话、跨域预检和授权地址，再构建静态文件。远端切换前校验站点 TLS，切换后核对页面和配置，失败时回滚。
