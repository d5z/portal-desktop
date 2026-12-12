# Beings Town Web

网页版支持 Being 对话、附件、历史搜索、模型设置、Town 配对和社区内容。桌面端提供本机 Portal、执行器、托盘和本地工具管理。

在自己的浏览器中使用完整的 Loom 链接连接 Being，在设置中配对 Town。连接信息保存在当前浏览器的本地存储中。使用共享设备时，请在离开前断开连接并清理站点数据。

## 运行网页版

从源码开发需要 Node.js 22.12 或更新版本。在仓库根目录执行 `npm ci`，再运行 `npm run dev:web`。

| 版本 | 构建命令 | 如何打开 |
| --- | --- | --- |
| 独立服务 | `npm run package:web` | 解压 `out/town-web.tar.gz`，进入 `web` 目录执行 `node server.mjs`，打开 `http://127.0.0.1:4174` |
| 静态网站 | `npm run package:web:static` | 将 `out/town-web-oss.zip` 解压到网站根目录或子目录，通过 HTTPS 打开 `index.html` |

独立服务可以用 `HOST` 和 `PORT` 设置监听地址与端口。反向代理需允许流式响应。静态网站默认直连 Being 与 Town，需要服务允许跨域访问。可通过 `WEB_STATIC_API_BASE` 在构建时指定 HTTPS 服务地址。请勿将凭据写入公开的站点配置。

手机上可以从设置页添加到主屏幕。浏览器回到前台后会重新检查对话进度。
