# Portal Web 与 Desktop 登录

## 展示站登录入口

本机展示站的登录入口由独立 Node 服务处理。服务在后台使用已登记的 Portal 基址发起登录，校验授权地址后将浏览器重定向到 DEV Home。展示站与 Web 使用同一回环主机，端口不同，浏览器可携带登录事务 Cookie 回到 Web 的 `auth/callback`。部署到不同主机时应由 Web 同源服务处理登录重定向。浏览器访问授权地址后，由 Hydra 为本次登录生成 `login_challenge` 并跳转至 `auth/login`。Home 返回 `portal_disabled` 时在展示站提示，不跳转到账号中心或 Web 首页。

## 本机联调

本机通过忽略文件 `.portal-home.local.json` 中的 `{"environment":"dev"}` 同时切换 Desktop 和 Web 开发环境。重新启动开发进程后生效。Desktop 使用 `pnpm run start`，原生回调端口固定为 47831。Web 开发服务器和构建后的 Node 服务均已挂载 Portal 代理，二选一启动。

- 热更新开发用 `pnpm run dev:web`。
- 联调构建产物先执行 `pnpm run build:web`，然后执行 `pnpm run start:web`。

源码启动时，DEV 默认监听 `127.0.0.1:5174`。独立发布包直接执行 `node server.mjs` 不读取本机配置，默认监听 `127.0.0.1:4174`。

| 发起方 | 客户端 | 精确回调 |
| --- | --- | --- |
| Desktop | `being-desktop` | `http://127.0.0.1:47831/oauth/callback` |
| Web 本机开发 | `being-portal-web-dev` | `http://127.0.0.1:5174/auth/callback` |
| Web 站点 | 每个环境单独登记 | `<PORTAL_WEB_PUBLIC_URL>auth/callback` |

下列 macOS / zsh 命令可以显式指定与 DEV 默认值相同的配置。环境变量优先于本机默认值。

```sh
pnpm run build:web
HOST=127.0.0.1 PORT=5174 \
PORTAL_WEB_PUBLIC_URL=http://127.0.0.1:5174/ \
BEING_HOME_BASE_URL=https://dev.beings.town/being-home/ \
PORTAL_WEB_CLIENT_ID=being-portal-web-dev \
pnpm run start:web
```

`HOST`、`PORT` 控制监听地址，`PORTAL_WEB_PUBLIC_URL` 指定浏览器访问的公开基址，保留路径前缀。只改 DEV 端口为 8080 时，默认回调随之改为 `http://127.0.0.1:8080/auth/callback`。显式指定站点基址时，以基址推导回调，例如 `https://portal-dev.example.com/app/auth/callback`。

Home 需设置相同的 `PORTAL_WEB_PUBLIC_URL`、`PORTAL_WEB_CLIENT_ID` 并启用 Portal，Hydra 对应客户端的 `redirect_uris` 需登记完整回调地址。不要混用 localhost 和 127.0.0.1。若会话接口返回 `404 portal_disabled`，需由 Home 完成配置。

Desktop 由主进程生成 PKCE、监听回环、校验登录结果并加密保存会话。返回按钮只唤起对应环境的应用。Web 当前标签跳转，Home 提供的 BFF 负责校验 state、换码、续期及撤销。浏览器只使用本站 HttpOnly Cookie，不接收原生令牌或 Heart 直连凭据。两端分别退出。

## 多站点回调

每个环境单独部署时，只配置本环境的 `PORTAL_WEB_PUBLIC_URL`。若同一 Node 或 Vite 代理为多个站点服务，可额外配置逗号分隔的站点白名单。以下示例仅用于同一个 DEV Home 和同一个 OAuth 客户端。

```ini
PORTAL_WEB_PUBLIC_URL=http://127.0.0.1:5174/
PORTAL_WEB_ADDITIONAL_URLS=https://portal-dev.example.com/,https://dev.example.com/portal/
BEING_HOME_BASE_URL=https://dev.beings.town/being-home/
PORTAL_WEB_CLIENT_ID=being-portal-web-dev
```

- Web 代理按原始 Host 和最长路径前缀选择已登记站点。入口网关应校验域名、终止 HTTPS 并保留 Host。未登记站点返回 404，站点标识不匹配返回 403。代理向 Home 写入选定的 `X-Being-Portal`，包括浏览器无法自行加请求头的授权回调。直接对接 Home 的静态站点网关也应按配置设置这个头。
- `PORTAL_WEB_ADDITIONAL_URLS` 只供本仓库的代理使用。Being Home 需要独立核对允许的站点，将站点、回调和客户端绑定到本次登录事务，回调时校验 state 和原站点。Hydra 需要逐条登记每个基址加 `auth/callback` 的精确地址。若 Home 只支持单站点，应为不同站点分别配置对应的 Home 服务入口。
- 不要跨 DEV、生产共享同一组配置。相同域名下的多个子路径共用浏览器 Cookie 范围，不能用于隔离不同信任域。

## Node 示例

打包后在解压目录运行。示例地址须替换为已登记的站点，反向代理保留 Host、路径前缀及 Origin。

```sh
PORTAL_WEB_PUBLIC_URL=https://portal.example.test/app/ \
PORTAL_WEB_CLIENT_ID=being-portal-web-dev \
BEING_HOME_BASE_URL=https://dev.beings.town/being-home/ \
node server.mjs
```

授权服务登记的回调为 `https://portal.example.test/app/auth/callback`。Node 从环境生成 `/app/web-config.json`。根路径部署时去掉 `app/`。开发模式可用相同变量覆盖本机默认值。生产独立服务未配置 Portal 基址时保留手动 Loom 模式。

## OSS 与同源网关

构建前导出上述三项环境变量，执行 `pnpm run package:web:static`。将静态包上传到站点前缀。也可直接配置以下 `web-config.json`。

```json
{"mode":"static","apiBase":"","portalBase":"https://portal.example.test/app/","accountBase":"https://dev.beings.town/being-home/","clientId":"being-portal-web-dev"}
```

网关先匹配下列路由，再将静态资源交给 OSS。可以将这两组路由原样转给上方的 Node 服务，由它执行方法白名单和路径映射。

```nginx
location ~ ^/app/(auth|api)/ {
    access_log off;
    proxy_pass http://127.0.0.1:4174;
    proxy_http_version 1.1;
    proxy_set_header Host $http_host;
    proxy_set_header Origin $http_origin;
    proxy_buffering off;
    proxy_cache off;
    proxy_redirect off;
    proxy_read_timeout 3600s;
}
```

直接接 Home 时，按 `web/portal-server.ts` 的方法表将 `/app/auth/…` 映射为 `/being-home/portal/auth/…`，将 `/app/api/v1/me…` 映射为 `/being-home/portal/api/v1/me…`。保留查询、请求体、Cookie、X-Being-Portal、X-Being-Expected-User、各条 Set-Cookie、303 Location 和 SSE。禁止记录回调参数、请求正文和凭据。HTTPS 站点使用 BFF 签发的 __Host- Cookie，Secure、HttpOnly、SameSite=Lax、Path=/。

## 能力与验收

独立 Portal 使用具名路由。模型设置通过 Home 的 `portal/api/v1/me/heart/chat/api/llm/` 请求，方法与 Desktop 共用 `llmMethods`。资料库、云电脑、应用、原生附件网关及模型设置需要各自接口开放，不能拿手动 Loom 或用户中心 Cookie 代用。登录后按本人、资格、开通、首次使用的顺序核对。只在用户明确确认后写已读，存量用户直接进入对话。

2026-12-18 只读检查时，DEV 的原生配置和 OpenAPI 正常，OIDC 发现入口返回 200，带本机站点标识的 Portal 会话返回 404 portal_disabled。独立测试 `node tests/portal-login.mjs` 使用本地替身。真实登录、注册、跨端读信、跨标签切号、重启恢复、HTTPS Cookie 和 OSS 网关仍需联调。
