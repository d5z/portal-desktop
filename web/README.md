# Beings Town Web

网页版支持 Being 对话、附件、历史搜索、模型设置、Town 配对和社区内容。桌面端提供本机 Portal、执行器、托盘和本地工具管理。

## 本地联调 CN

在仓库根目录执行 `pnpm run dev:web:cn`。需要本机 Chrome。命令读取 [CN 公开配置](../deploy/web-cn.env)，把静态页面打包到临时目录。仅本次打开的独立浏览器会从本地加载官网 `/being-web/` 下的文件，地址栏保留登记的 HTTPS 地址。账号、OAuth 和 Home API 连接真实 CN 环境，所有业务操作会实际生效。无需修改 hosts、证书或线上网关。

窗口自动进入登录页。手动登录后检查回跳、会话恢复、账号资料和聊天加载。关闭该窗口结束联调。修改源码后重新运行命令。只检查匿名会话、静态资源与 OAuth 登录入口可运行 `pnpm run dev:web:cn --smoke`，该模式不提交账号凭据。两种模式都不会上传静态文件。

## Being 名称

Web 与 Desktop 从当前对话的 Heart 连接读取 `GET /api/status`，直接显示非空的 `being_name`（包括 `Being`），缺失或为空时兼容 `name`。确认收到本轮回复后重新读取名称，包括从历史补回的回复，不解析聊天正文。网关首次读取失败时，等待重连或手动刷新再重试。侧栏头像取名称首字，顶栏和资料卡显示名称。状态接口不可用时保留档案名。显示名称不参与 Home 历史记录或会话路由。

## Home 服务端会话模式

Web 仅支持 Home 云端授权。静态构建、Vite 和 Node 站点都需要以下五项公开配置。未配置时提示站点管理员配置登录，不再显示 Loom 链接输入框或使用旧的直连凭据。

| 构建变量 | web-config.json | 示例 |
|---|---|---|
| PORTAL_WEB_PUBLIC_URL | portalBase | https://www.example.test/work/ |
| WEB_HOME_API_URL | homeApi | https://api.example.test/ |
| BEING_HOME_BASE_URL | accountBase | https://account.example.test/ |
| WEB_OAUTH_ISSUER | issuer | https://id.example.test/oidc/ |
| PORTAL_WEB_CLIENT_ID | clientId | example-web |

站点和 API 使用同站 HTTPS。向 Home 登记完整站点前缀和客户端，向授权服务登记 API 下的 auth/session/callback。检查 issuer 下的 oauth2/auth 和 PKCE。账号链接走 accountBase，账号业务和会话走 homeApi。apiBase 仍用于 Town。页面启动查询服务端会话，不在浏览器存储 OAuth 令牌。

所有环境的 Web 站点在账号就绪后从 Home 的 `GET /v1/me/heart` 读取已绑定的 `heart_being_id`，统一直连 `https://echo.beings.town/{heart_being_id}`。健康检查、状态、历史、活跃流、发送、停止和模型请求复用[桌面 Heart 路由表](../desktop/shared/chat/routes.ts)。Town 配对码通过同一条 `POST /api/chat/stream` 请求获取。

Echo 需要识别浏览器可发送的会话 Cookie，允许站点来源携带凭据跨域访问，并支持 GET、POST、PATCH 和 `X-Being-Web-Client`、`X-Being-Expected-User`、`Content-Type` 的预检。Home 专属 Cookie 不会自动发往 Echo。

普通请求、模型与 SSE 均携带 Cookie 和登记客户端。敏感操作触发密码复核，完成后手动重试。云电脑内嵌只读画面需 computer:read，浏览器原生 WS 自动携带观看 Cookie，CSP 需允许 API 的 HTTPS 和 WSS。打开独立窗口还需 computer:connect，使用短效表单和 Home 确认。

本机用 `pnpm exec vitest run tests/web-unified.test.ts` 验证配置、OAuth、模型和流式请求。使用本机 Chrome 运行 `node tests/web-session-browser.mjs` 验证重启、复核与确认表单，运行 `node tests/web-computer-preview.mjs` 验证只读画面和会话撤销。切换时确保 HTML、静态资源和配置来自同一版本，回退时一起恢复。

## 页面布局

Web 按浏览器窗口宽度切换布局，平板分屏也遵循相同规则。

| 可用宽度 | 导航与对话 | Being Home |
| --- | --- | --- |
| ≤ 760px | 右滑或轻点左上角打开侧栏。顶部搜索，中间切换对话，底部点账号展开帮助和退出登录，设置按钮打开设置 | 全屏打开 |
| 761–1023px | 左侧导航和对话并排 | 右侧抽屉覆盖对话，点击外部或关闭按钮返回 |
| ≥ 1024px | 桌面三栏，右栏可收起 | 默认停靠在右侧 |

DEV 和 PRE 的手机侧栏在新标签页打开所属环境的种子花园、书架和 Grove 市集公开页面。手机暂不开放需要 Town 认证的卷轴、小镇社交、插件目录和配对设置。宽度不足 1024px、高度不超过 480px 的触屏横窗也使用手机导航。

CN 和显式关闭 Town 的站点不初始化 Town，隐藏侧栏「更多功能」、已固定的 Town 入口、配对设置和手机「发现」区，保留原有固定记录。打开旧的小镇链接时显示对话页。普通设置、搜索和账号操作继续可用。

宽度达到 1024px 时，种子、卷轴、书架和 Grove 市集等页面与对话并排显示。点击标题旁的分栏按钮可收起或展开对话。旋转屏幕或调整窗口时沿用同一个聊天框架。主动打开详情或切换标签后，跨布局保留所选标签。手机设置页可点选分类，也可在内容区左滑进入下一项、右滑返回上一项。分类栏可横向滚动，输入框、滑块和横向滚动内容保留原有手势。

Portal 登录、回调和会话恢复见[登录与部署](being-home-login.md)。页面验证资格、开通进度和首次来信后进入聊天。点击信封卡片可以重读来信。

独立 Portal 登录后，在「设置 → Town」点击自动配对，Web 会通过当前会话向 Being 请求配对码，并向 Town 确认。配对凭据按站点、账号和 Being 分开保存，首次切换到此方式需要重新配对。

两种 Web 登录方式共用同一个对话入口和桌面端的消息卡片解析器。新增卡片时，在共享消息流注册渲染逻辑，在 Web 入口提供对应的浏览器能力。应用连接支持市场工具回执、独立安装链接和回复末尾单独一行的 `_connector_action_v1` 连接 JSON（也支持独立段落的 JSON 代码块）。识别后仅在展示层移除协议内容，原始消息保留。Portal 登录时，Web 在场景提示中携带与桌面端一致的 Home 应用工具入口。文本只能推荐当前环境的应用，连接前需要校验目录并由用户点击。重新授权和工具启用仍需工具回执。

Portal 模式使用当前账号和 Being 校验卡片。应用详情不可访问时保留刷新，身份匹配后可在 Home 核对应用，不推断连接状态。Home 需允许读取应用详情、连接器详情和授权状态，以及重新授权的预览、确认、推进和批量启用工具。工作区目录使用 `GET /v1/me/files`，预览与下载使用 `GET /v1/me/files/content`。静态站点直连 Home，需要两个接口允许站点来源、携带凭证及 `X-Being-Web-Client`、`X-Being-Expected-User` 请求头的跨域预检。缺少可信图片查询网关时只显示图片生成回执。

在「设置 → 外观与阅读」开启「启用对话创建」后，点击对话标题可以新建、切换和移除对话。关闭开关仍可切换已有对话。目录仅保存在当前浏览器，刷新后回到主对话，不跨设备同步。聊天按 `scene_id` 区分，Portal 登录时未标记对话的旧消息归入主对话。移除只影响本地目录，不删除服务端消息。

聊天历史和待发送队列按 Being 地址隔离。如果在另一个标签页切换了 Being，旧聊天帧重新加载时不会用新连接发送原来的排队消息。请刷新整个页面以使用新连接。

在**设置 → 外观与阅读 → 消息布局**中选择「气泡」（默认）或「对话流」。对话流让回复铺满聊天区的可用宽度。切换时保留草稿，当前浏览器会记住选择。

在**设置 → 通用 → 界面语言**中选择简体中文、English 或跟随浏览器。默认按浏览器偏好顺序选择支持的语言，均不匹配时使用英文。浏览器将偏好保存在本站的 `town.language` 中。页面、聊天帧和同站点的其他标签页会立即同步，无需刷新，未发送的草稿会保留。桌面客户端独立保存偏好。

宽屏左栏顶部的 Being 头像可返回主对话，中间显示对话、搜索和已固定的入口。点击「更多功能」可固定或取消固定常用入口，固定顺序保存在当前浏览器。左下角菜单提供设置、对话与帮助和退出登录。点击菜单外部（包括聊天区）可收起菜单。「关于 Being」在「对话与帮助」中。设置以弹窗打开，可搜索分类，按 Esc 先清空搜索，再关闭弹窗。Web 不提供事项、本机 Portal 或悬浮输入。外观与阅读支持跟随系统、主题预设、导入导出、字号、思考过程和每次加载的历史条数。已导入的颜色和字体仍然生效，暂时隐藏手动编辑入口。「设置 → 模型」在 Home 登录后先验证账号和 Being，再读取 Echo 的 `/api/llm/config`。仅当接口返回可用配置时展示编辑器。Echo 需支持同路径下的 config（GET、PATCH）、routes 和 models（GET）、keys（POST），静态站点还需要对应方法的跨域预检。每次写入前重新核对身份。本机 subagent 在桌面端配置，手机设置页隐藏此入口。应用通过当前登录方式访问 Home。

网页版与桌面端首次使用时跟随系统明暗设置，也可在「外观与阅读」中选择浅色、深色、晨雾、夜海、霞光或鎏金。晨雾与霞光使用浅色界面，夜海与鎏金使用深色界面。切回跟随系统会恢复默认明暗配色，保留已保存的自定义主题。每个浏览器单独保存选择。

Web 外壳和对话帧在加载部署配置前先应用浏览器保存的主题。会话建立后由外壳同步主题。支持主题色的浏览器会使用当前面板颜色。Web 构建会为六套预设生成同目录的安装清单，部署时应保留所有 `manifest.*.webmanifest` 文件。自定义主题的启动背景沿用对应的浅色或深色预设。已安装的应用何时更新启动画面取决于浏览器和系统。

桌面端和 Web 顶部的「思考中」「执行中」「已完成」只通过状态灯呈现，屏幕阅读器仍可播报。等待确认和出错等提示保留文字。输入框随内容增高，最高为 240 像素或可视高度的 32%，取较小值。有附件或待发队列时，高度比例降至 28%。超出后可在框内滚动。

选中消息中的文字后，点击「添加到聊天」可将选中的纯文本追加到当前草稿，已有内容会保留。附件读取期间也可以点击发送或按回车。客户端会等待读取完成，如果期间修改了草稿或更换了附件，需要重新发送。

浏览器未占用时，Ctrl/⌘ + F 搜索对话，Ctrl/⌘ + 1 回到主对话，Ctrl/⌘ + 逗号打开设置。

在「设置 → 键盘快捷键」点击键位即可录制，按 Esc 取消。触屏设备也可以先点选修饰键，再选择主键。键位旁的叉号取消绑定，回转箭头恢复单项默认值，搜索框旁的列表回转图标恢复全部默认值。灰色带锁键位由系统或插件管理，无法录制。

## Being Home、应用和云电脑

电脑端聊天顶栏左侧显示当前对话，有多个对话或开启新建功能时可展开切换。点击中央的 Being 名称可查看自主活动、切换当前对话的自主消息显示和自主醒来。全部对话模式下始终显示自主消息。手机端保留侧栏导航。

窗口宽度达到 1024 像素时，对话页默认显示左侧导航、中间对话和右侧 Being Home。点击 Being Home 右上角的关闭按钮收起右栏，对话顶栏才会显示「打开右侧栏」图标。较窄的窗口点击同一图标会打开 Being Home 弹窗，关闭后图标重新出现。「设置 → 应用」仅显示云端应用。右栏「详情」显示当前对话和自主醒来状态，应用设置和模型设置在「配置」下，「资料库」提供最近文件、工作区目录、搜索、预览和下载。登录 Home 后，应用页可以搜索云端应用、打开 Home 连接入口、查看已安装应用的账号和工具、搜索和切换工具。应用详情按账号展示工具，默认折叠并显示已启用数量。展开后可搜索工具名称和说明，单独切换或启用该账号全部已授权工具。开启写操作工具需要额外确认。有账号时，点击「断开」并确认会断开该应用的全部账号，停止相关工具调用，保留历史记录。其他账号管理仍在 Home 完成。云电脑页支持启动、停止和在新窗口打开桌面。浏览器需要允许此站点打开新窗口。

Portal 向 Home 的 `POST /auth/session/login` 提交 `return_to`，校验授权地址后跳转。回调由 Home 的 `/auth/session/callback` 处理。

「Being Home → 详情 → 配置 → 云端数据管理」与 Desktop 共用状态、影响预览和确认界面。Home 通过 `GET /v1/me` 返回 `lifecycle`，只有允许且有预览的操作才能确认。Web 在提交前重新检查账号、Being 档案及预览版本。当前标签页只保存任务回执，不保存密码。

云电脑使用 `/v1/me/computer` 下的业务接口。预览与控制分离，观看会话不会获得输入权限。

Being 返回的 `being.files` 文件卡片使用共享预览组件。浏览器需要登录与当前 Being 匹配的 Home 账号，并允许跨域读取文件。图片、音频、PDF、XLSX、PPTX、文本及代码按需加载，HTML 仅显示无脚本的静态预览。超过 8 MiB 的文件请在 Home 中打开。

聊天帧使用桌面端的消息样式和 Connector 回执解析。需要扫码、API Key、填写额外字段或复用已有账号时，卡片提示前往「设置 → 应用」。首次连接无需额外字段的 OAuth 应用时，点击卡片后由 Home 预览并确认连接，再打开服务商授权页。首次授权和重新授权都会在当前会话中复查状态，返回页面或关闭授权窗口时立即检查，等待回调或准备期间每 3 秒复查，最多 45 次，过期或离开会话即停止。聊天卡片不提供 Home 管理链接，也不会自动接管旧授权。重新授权仅限回执指定的原 OAuth2 账号。涉及接管旧授权的操作请在 Home 处理。图片生成状态查询仅为生产 Echo 连接启用，需浏览器能访问对应的 Being 图片网关。

通用 Web 会话模式下，点击云电脑小窗或右上角的放大图标即可在当前页面查看。宽屏支持聊天分屏和最大化，手机横竖屏均使用页内全屏。点关闭图标或按 Esc 收起，布局切换保留聊天草稿和观看连接。画面始终只读，只有点击「人工接管」才会打开独立窗口进行确认。

Web 使用浏览器的 Home 会话，不能读取 Electron 的登录凭据。要在页面内访问资料库、应用和云电脑，Home 需要支持浏览器会话访问 `/v1/me` 及其子资源，并允许部署站点的来源、带凭据的请求和所需的预检。跨站 Cookie 策略也可能阻止访问。登录后请刷新面板。无法核验当前 Being 时，页面提示重试，禁止在此直接操作账号和云电脑。Web 服务的 `WEB_ALLOWED_ORIGINS` 只影响自身代理。

## 发送附件

连接生产 Echo 时，开发服务器和独立服务通过 `/attachment-api/api/` 复用桌面端的上传、解析和消息回执。静态部署需将 `apiBase` 指向同步更新的独立服务，并配置 `WEB_ALLOWED_ORIGINS`。该服务会接收 Being 凭据并暂存上传文件，请仅使用受信任的服务，预留临时磁盘空间，允许流式响应和最长 330 秒的传输。单个文件上限 128 MiB，网关限制可能更低。只发附件或解析内容超出消息元数据容量时，Web 将解析资料放入历史兼容的消息正文，原文件通过附件引用关联。

无 API 服务的纯静态站点和自部署 Heart 继续通过原有 Base64 方式发送，单个文件上限 10 MiB。此时历史附件是否可恢复取决于 Heart 返回的数据。

## 运行网页版

从源码开发使用 Node.js 22（至少 22.13）或 24 及以上版本。先将上表五项配置作为环境变量传入启动进程，再在仓库根目录运行 `ELECTRON_SKIP_BINARY_DOWNLOAD=1 pnpm install --frozen-lockfile` 和 `pnpm run dev:web`，默认打开地址为 `http://127.0.0.1:5174`。也可运行 `pnpm run build:web` 后用 `pnpm run start:web` 联调，两个入口都按显式站点配置启动。已有桌面开发环境可直接运行第二条命令。

| 版本 | 构建命令 | 如何打开 |
| --- | --- | --- |
| 独立服务 | `pnpm run package:web` | 解压 `out/town-web.tar.gz`，进入 `web` 目录执行 `node server.mjs`，打开 `http://127.0.0.1:4174` |
| 静态网站 | `pnpm run package:web:static` | 将 `out/town-web-oss.zip` 解压到网站根目录或子目录，通过 HTTPS 打开 `index.html` |

## 部署配置

独立服务默认只监听本机，可在启动时用 `HOST` 和 `PORT` 修改。反向代理需保留站点的 Host 请求头并允许流式响应。静态站点也必须配置 Home 授权。

| 变量 | 生效时间 | 用途 |
| --- | --- | --- |
| `WEB_TOWN_ORIGIN` | 服务启动 | Town 服务的源，默认 `https://beings.town`。仅使用协议、主机和端口 |
| `WEB_LOOM_ENDPOINT` | 服务启动 | 可选的 Loom 服务地址，可包含路径。浏览器连接的地址与 `/_web/config` 返回的地址匹配时使用转接 |
| `WEB_ALLOWED_ORIGINS` | 服务启动 | 允许跨域调用该服务的站点源，以逗号分隔，例如 `https://town.example.org`。不带路径或尾斜杠 |
| `WEB_STATIC_API_BASE` | 构建静态站点 | 指定 HTTPS 网关地址，例如 `https://api.example.org`。跨域部署时在网关允许静态站点的源 |

站点配置可被访问者读取。请勿将带有令牌的 Loom 链接写入环境变量或打包文件。上述服务地址不接受用户名、密码、查询参数或片段。

手机上点消息旁的「…」可以查看时间和复制消息。鼠标用户打开右栏或缩窄窗口后，仍可用文本右键菜单和选文「添加到聊天」。触屏设备上的资料库工具栏、视图切换和文件操作按钮保留至少 44 × 44 CSS 像素的点击区域。设置页直接显示六个分类，也可以通过搜索定位设置。横屏时保留子页返回按钮，收起重复的分类标题。应用详情支持搜索工具，开启写权限前仍需确认。手机上可以从设置页添加到主屏幕。浏览器回到前台后会重新检查对话进度。

本地开发服务器运行时，可单独执行 `node tests/web-home-browser.mjs`。需要 Playwright 的 Chromium、Firefox、WebKit 浏览器。脚本拦截 Loom 和 Home 请求，检查对话、连接卡、写权限确认、云电脑跳转、账号隔离、窄屏输入、六个设置分类和应用工具开关。真实登录、授权及远程桌面需要在已配置的部署环境另行验证。

## 分发与署名

网页版采用 Apache-2.0 许可。两种发行包的根目录均包含 `LICENSE`、`NOTICE` 和第三方许可文件。重新打包或部署静态站点时请保留这些文件。自定义版本建议标明维护方和支持渠道。

### 应用和插件

「飞书机器人」和个人「飞书」在应用目录中各自独立。机器人与 Desktop 共用详情页。Web 通过当前环境的 Home 会话调用 `GET /v1/me/feishu-bot` 读取状态，调用 `PUT` 提交绑定、验证、设置和工具预览。读取状态后和写入前，通过 `/v1/me` 核对账号、聊天 Being 及其档案。机器人命令的 `expected_being_id` 取自本次打开应用目录后首次核验通过的机器人响应，后续响应必须与该值一致。工具开关使用机器人通道的 `connector-tools`。机器人权限受限时，个人连接仍可从原有 Kit 入口管理。

Web 和 Desktop 的「全部开启」会重新读取工具列表，仅开启当前机器人通道下已授权且尚未开启的 `feishu_app_bot.*` 工具。搜索只影响列表展示。若包含写操作，客户端会显示工具总数和写操作数量，等用户确认后再向 `/v1/me/kit-installations/{id}/connector-tools/enable-all` 发送一次 POST。已授权工具全部开启后，按钮自动隐藏。

点击「创建飞书应用」时，Web 预开新标签页，收到 `begin` 返回的可信 `verification_url` 后跳转。若新窗口被拦截，可用「重新打开飞书」继续同一次申请。服务端负责自动接入，页面在等待时每 6 秒调用 `poll`，返回页面时刷新状态。5 分钟内创建并通过审批无需手填凭据。服务端返回 `expired`、`check_app` 或等待满 5 分钟后仍返回 `pending` 时可手动填入 App ID 和 App Secret。停用可恢复，断开机器人连接使用 `unlink`，不移除个人账号。

独立登录使用 Home Web 会话和当前账号，先核对 /v1/me 的 user.id 和 being.being_id。工具授权使用 being.id 作为 being_profile_id。Home 需要开放 /v1/me 下的 app-catalog、kit-installations、详情、being-access 和 connector-tools。读操作用 GET，工具开关用 PUT。断开时先 POST `kit-installations/{id}/actions` 提交卸载，回读确认已移除后再 POST `kit-releases/{release_id}/connector-accounts/{connection_id}/remove` 移除账号。具体方法见 web/app-routes.ts。静态网关需同步允许这些路径并保留来源和账号校验。

目录和安装列表分别处理 404，保留另一条接口返回的内容。搜索和分页统一使用 app-catalog。目录返回 404 时，「全部」下方另列 Grove 公开应用与工具，不推断安装或授权状态。插件页只展示 Grove 公开插件。扫描本机、安装本地应用、导入和运行插件需要桌面客户端。

已有本机 5174 开发服务时，独立执行 `node tests/web-app-settings-browser.mjs` 使用 Chrome 和模拟 Home 响应测试桌面及手机布局、工具授权和部分接口缺失。协议和共享组件测试见 `node --test tests/web-app-settings.mjs`。

### 窄屏设置导航

Web 按外层窗口宽度选择布局。宽度不超过 760px 时使用手机布局。宽度小于 1024px、高度不超过 480px 的触屏横屏也使用手机布局。其余小于 1024px 的窗口以侧边抽屉展示 Home，1024px 起使用并排布局。

手机设置页使用单行分类栏，先收紧按钮间距，文字仍放不下时仅分类栏横向滚动。切换分类、调整窗口或改变字号时保持选中项可见。分类栏将“外观与阅读”和“键盘快捷键”简写为“外观”和“快捷键”，搜索和页面标题保留全称。更宽的窗口沿用侧栏。通用页合并语言和自主唤醒，设备安装完成后快捷访问只展示安装状态。

## 静态发布

用 `pnpm run deploy:web <dev|pre|cn>` 选择环境。旧命令 `pnpm run deploy:web:pre` 等仍可用。只检查当前站点时加 `--check`，例如 `pnpm run deploy:web pre --check`。只读检查访问首页、对话页和运行配置，无需 SSH 或登录。

| 环境 | 公开配置 | 站点 | 客户端 ID | GitLab 受保护标签 |
|---|---|---|---|---|
| dev | [web-dev.env](../deploy/web-dev.env) | https://dev.beings.town/being-web/ | being-web-dev | `web-dev-*` |
| pre | [web-pre.env](../deploy/web-pre.env) | https://home.beings.town/being-web/ | being-web-pre | `web-pre-*` |
| cn | [web-cn.env](../deploy/web-cn.env) | https://www.meetbeing.com/being-web/ | being-web-cn | `web-cn-*` |

### 三环境连续发布

本机执行 `pnpm run deploy:web:all` 或 `pnpm run deploy:web all`。先核对三个站点及其独立 SSH 目标，输入 `DEV PRE CN` 确认一次。脚本先完成全部登录预检与分环境构建，随后按 DEV → PRE → CN 的顺序发布，每站通过公网检查才继续。任一步失败立即停止，已成功发布的站点保留新版本。远端文件比对失败时当前站点会自动回滚，公网检查异常需要核对该站点状态。可用单环境命令重试。批量发布不复用单站 SSH socket，GitLab 仍按环境单独审批。

只读检查三个站点可执行 `pnpm run deploy:web:all --check`。

每份公开配置包含 `WEB_DEPLOY_ENV`、站点、客户端 ID、Home API、账号中心、OIDC issuer 和 Town。CN 留空 `WEB_TOWN_ORIGIN`，关闭 Town。构建产物分放在 `out/web-static-<环境>/`。主页面与对话页通过 `(await loadDeployment()).environment` 读取 `web-config.json` 的 `environment`，取值为 `dev`、`pre` 或 `cn`，也可查看 HTML 根节点的 `data-environment`。未标记的旧站点返回 `undefined`。请求地址仍取自配置里的各服务 URL。

### 私有部署凭据

本机按环境读取仓库外的 `~/.config/portal-desktop/web-<环境>.env`。目录权限设为 `700`，文件权限设为 `600`，归当前用户所有。每个文件只放对应环境的变量。PRE 文件格式如下，DEV 或 CN 分别使用 `WEB_DEV_` 或 `WEB_CN_` 前缀。

```dotenv
WEB_PRE_DEPLOY_TARGET=deploy-user@pre.example.test
WEB_PRE_SSH_PASSWORD='replace-with-private-password'
```

使用 SSH 密钥时可省略密码行，也可以只设置对应的 `WEB_PRE_DEPLOY_TARGET` 等目标变量。密码由 SSH askpass 从私有文件读取，无需执行 `source`。旧文件里的站点和客户端 ID 必须与公开配置一致。禁止把 SSH 凭据写入 `deploy/`。

### GitLab 与发布流程

按 `being-web-dev`、`being-web-pre`、`being-web-cn` 分别设置受保护的环境级文件变量 `WEB_SSH_KNOWN_HOSTS` 和 `WEB_DEPLOY_ENV_FILE`，后者使用上述私有文件格式。也支持 `WEB_SSH_PRIVATE_KEY` 文件和环境对应的目标变量。CI 不读取开发机的私有文件。只有对应环境的受保护标签可以手动发布。同一环境的任务串行执行，发布后再次核对公网配置。

每台机器需先核对 SSH 主机指纹，并配置 [Caddy 静态路由](../deploy/being-web.caddy)，部署账号需可写 `/srv/being-web`。本机发布时核对站点、客户端和 SSH 目标，输入大写环境名确认。脚本检查匿名会话、跨域预检和授权地址，核对构建配置后上传。服务器持锁检查 TLS，切换 `current` 后比对首页、对话页、运行配置、安装清单和 favicon。远端比对失败会切回上一版。
