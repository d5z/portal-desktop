# Portal Web 登录接入

你好，Portal Web 和 Desktop 共用现有授权接口 `/oidc/oauth2/auth` 和 Token 接口 `/native/oauth/token`（换取和刷新），无需新增接口。

麻烦为 Web 登记以下 OAuth 回调地址，保留 Desktop 原有回调。

- 本机开发用 `http://127.0.0.1:5174/oauth/callback`
- 本机打包联调用 `http://127.0.0.1:4174/oauth/callback`
- 正式域名确定后再补充 HTTPS 回调地址

请沿用 Desktop 的授权码和 PKCE 流程，登录成功后向本次请求指定的已登记地址返回 `code` 和原样的 `state`，换取及刷新 Token 时返回 `being_connection`。

配置好后请告知 Web 使用的 Client ID。通知原页面和自动连接 Being 由 Web 端处理。
