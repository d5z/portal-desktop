# Portal Web 与 Desktop 登录

## Web 站点

Portal Web 只使用 Home 服务端会话。浏览器直接访问登记的 API 地址。Node 与静态服务器只提供页面、资源和公开配置。Desktop 继续使用自己的原生 OAuth 客户端、回调和 Bearer 凭据。

在 Home 登记完整站点前缀、Web 客户端和允许的权限，在 OAuth 服务登记 API 基址下的 `auth/session/callback`。账号站点承载登录和授权页面。API、账号站点、issuer 和页面基址可以不同，不能用页面地址推断 API 回调。跨来源请求必须符合 Home 的同站与 Origin 策略。

静态站在构建时提供[五项环境配置](README.md#home-服务端会话模式)，Node 和 Vite 在启动时读取相同配置。公开配置写入或返回 `web-config.json`。如需给 Node 站点配置多个入口，使用 `PORTAL_WEB_ADDITIONAL_URLS` 指定逗号分隔的已登记地址。入口共享客户端和 API，服务端只按 Host 与路径前缀选择页面。反向代理保留 Host。未配置 Portal 时，独立 Loom 连接仍然可用。

## 登录与会话

Web 根据部署生成的 `web-config.json` 中的 `environment` 核对账号站点和授权服务。DEV 登录页为 `https://dev.beings.town/being-home/auth/login`，PRE 为 `https://home.beings.town/auth/login`，CN 为 `https://account.meetbeing.com/auth/login`。发布预检核对实际重定向的登录页和动态 `login_challenge`。浏览器仍打开授权服务返回的地址，不拼接登录参数。未标记环境的旧站点沿用原配置。

1. 页面以 `credentials: include` 和公开的 `X-Being-Web-Client` 请求 `GET /auth/session`。未登录返回 401。
2. 用户触发登录后，向 `POST /auth/session/login` 提交站点前缀内的 `return_to`。校验授权端点、客户端、回调、授权码类型和 PKCE S256 后进行顶层导航。
3. Home 在 API 回调中完成换码并设置 HttpOnly Cookie。浏览器返回站点后重新读取会话，再请求 `GET /v1/me`、资格、开通进度和首次来信。前端不接收或持久化 OAuth 令牌。
4. 账号业务和文件使用 Home 的 `/v1/me` 接口。就绪后通过 `GET /v1/me/heart` 取得绑定，模型和聊天流在所有环境直连 `https://echo.beings.town/{heart_being_id}`，携带当前会话的 `X-Being-Expected-User`。不得自行设置 Origin 或添加 Bearer。账号切换后停止原账号的请求并重新确认会话。
5. 收到 `reauthentication_required` 时用 `POST /auth/session/reauthenticate` 完成复核，用户确认后手动重试。退出使用 `POST /auth/session/logout`。两者都校验预期用户。

创建飞书应用（`PUT /v1/me/feishu-bot`，`action=begin`）失败时，Web 和 Desktop 仅用 Toast 提示。Web 在创建前核对账号和提交创建请求时仍检查服务端响应，遇到 `reauthentication_required` 不弹出密码框、不自动重试。只有获取到有效的 `verification_url` 才会打开飞书。

## 云电脑

通过 `POST /v1/me/computer/live-view-session` 获得只读观看权限。浏览器访问返回的预览路径，WSS 握手由浏览器携带 Cookie 和 Origin。收起、放大与分屏不更换连接。结束观看时清空画面并撤销授权。人工接管使用 `POST /v1/me/computer/desktop-handoff`，核对目标并以顶层表单提交到 API 的 `desktop/web/start`。不要通过 URL 传递授权信息。

## 验证

- 本机运行 `node tests/portal-login.mjs`、`node tests/web-session-browser.mjs` 和 `node tests/web-computer-preview.mjs`，使用隔离服务验证回跳、账号隔离、复核与预览。
- `pnpm run dev:web:cn --smoke` 访问真实 CN 登录入口，不提交密码。真实登录和人工接管需要用户在独立窗口完成确认。
- 为目标环境设置五项配置后，运行 `node tests/web-prod-login.live.mjs` 核验预检、匿名会话和授权地址，运行 `node tests/web-login-scopes.live.mjs` 核对 Web 业务权限。两个脚本均会创建匿名登录事务，不保存授权地址或 Cookie。
