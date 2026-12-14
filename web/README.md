# Beings Town Web

网页版支持 Being 对话、附件、历史搜索、模型设置、Town 配对和社区内容。桌面端提供本机 Portal、执行器、托盘和本地工具管理。

在自己的浏览器中使用完整的 Loom 链接连接 Being，在设置中配对 Town。连接信息保存在当前浏览器的本地存储中。使用共享设备时，请在离开前断开连接并清理站点数据。

聊天历史和待发送队列按 Being 地址隔离。如果在另一个标签页切换了 Being，旧聊天帧重新加载时不会用新连接发送原来的排队消息。请刷新整个页面以使用新连接。

在**设置 → 外观与阅读 → 界面语言**中选择简体中文、English 或跟随浏览器。默认按浏览器偏好顺序选择支持的语言，均不匹配时使用英文。切换前请保留未发送的草稿。确认后，本站会把选择保存在浏览器本地存储的 `town.language` 中，并刷新页面。取消会保留当前语言。

## 运行网页版

从源码开发使用 Node.js 22（至少 22.13）或 24 及以上版本。在仓库根目录运行 `ELECTRON_SKIP_BINARY_DOWNLOAD=1 pnpm install --frozen-lockfile` 和 `pnpm run dev:web`，默认打开地址为 `http://127.0.0.1:5174`。已有桌面开发环境可直接运行第二条命令。

| 版本 | 构建命令 | 如何打开 |
| --- | --- | --- |
| 独立服务 | `pnpm run package:web` | 解压 `out/town-web.tar.gz`，进入 `web` 目录执行 `node server.mjs`，打开 `http://127.0.0.1:4174` |
| 静态网站 | `pnpm run package:web:static` | 将 `out/town-web-oss.zip` 解压到网站根目录或子目录，通过 HTTPS 打开 `index.html` |

## 部署配置

独立服务默认只监听本机，可在启动时用 `HOST` 和 `PORT` 修改。反向代理需保留站点的 Host 请求头并允许流式响应。静态站点默认直连 Being 与 Town，目标服务需允许站点跨域访问。

| 变量 | 生效时间 | 用途 |
| --- | --- | --- |
| `WEB_TOWN_ORIGIN` | 服务启动 | Town 服务的源，默认 `https://beings.town`。仅使用协议、主机和端口 |
| `WEB_LOOM_ENDPOINT` | 服务启动 | 可选的 Loom 服务地址，可包含路径。浏览器连接的地址与 `/_web/config` 返回的地址匹配时使用转接 |
| `WEB_ALLOWED_ORIGINS` | 服务启动 | 允许跨域调用该服务的站点源，以逗号分隔，例如 `https://town.example.org`。不带路径或尾斜杠 |
| `WEB_STATIC_API_BASE` | 构建静态站点 | 指定 HTTPS 网关地址，例如 `https://api.example.org`。跨域部署时在网关允许静态站点的源 |

站点配置可被访问者读取。请勿将带有令牌的 Loom 链接写入环境变量或打包文件。上述服务地址不接受用户名、密码、查询参数或片段。

手机上可以从设置页添加到主屏幕。浏览器回到前台后会重新检查对话进度。

## 分发与署名

网页版采用 Apache-2.0 许可。两种发行包的根目录均包含 `LICENSE`、`NOTICE` 和第三方许可文件。重新打包或部署静态站点时请保留这些文件。自定义版本建议标明维护方和支持渠道。
