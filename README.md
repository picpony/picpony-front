# PicPony 小马图库

<p align="center">
  <img src="./assets/readme/hero.svg" width="100%" alt="PicPony 小马图库：看图，本该如此优雅。为小马同好打造的图库与社区，以 Material 3 从头设计。">
</p>

<p align="center">
  <a href="https://dev.picpony.top"><b>在线访问 ↗</b></a>&nbsp;&nbsp;·&nbsp;&nbsp;<a href="#快速开始"><b>快速开始</b></a>&nbsp;&nbsp;·&nbsp;&nbsp;<a href="./docs/README.md"><b>项目文档</b></a>
</p>

PicPony 是小马图片浏览与社区站点的前端。图库、论坛与个人空间共用 Material 3 设计系统，支持桌面、手机与 PWA 安装。

<details>
<summary>产品一览</summary>

<p align="center">
  <img src="./assets/readme/showcase.webp" width="100%" alt="PicPony 桌面与手机首页：顶部为近日推荐，下方为瀑布流图库。">
  <img src="./assets/readme/detail.webp" width="100%" alt="桌面与手机上的图片详情页。">
  <img src="./assets/readme/themes.webp" width="100%" alt="十一种内置主题配色（十套角色主题与动态「天空」，支持从图片取色），展示暮光闪闪、小蝶、瑞瑞、天琴与云宝黛西主题。">
  <img src="./assets/readme/features.svg" width="100%" alt="以图搜图、中文标签、论坛、收藏夹、标签订阅、彩彩 AI、内容分级、线路与画质及 PWA。">
</p>

</details>

## 快速开始

需要 [Bun](https://bun.sh) 和 Node.js 22.18 或更高版本。

```bash
bun install
bun run dev
```

打开 [localhost:3100](http://localhost:3100)。开始修改前阅读 [AGENTS.md](AGENTS.md)。

| 命令 | 作用 |
| --- | --- |
| `bun run dev` | 本地开发，端口 3100 |
| `bun run build` | 生产构建 |
| `bun run start` | 启动生产服务 |
| `bun run check` | 格式、Lint、类型、测试与生成产物校验 |
| `bun run colors:write` | 重新生成主题配色 |
| `bun run package:standalone` | 打包独立部署产物 |

## 技术架构

<p align="center">
  <img src="./assets/readme/architecture.svg" width="100%" alt="浏览器包含组件、资源缓存、API 适配器和动效引擎；Next.js 负责路由、SSR、缓存、限流、代理和图片优化；上游为 PicPony 后端与 Derpibooru。">
</p>

| 层 | 选型 |
| --- | --- |
| 框架 | Next.js 16，App Router、standalone 输出、Babel React Compiler |
| 界面 | React 19、TypeScript 5.9、Tailwind CSS 4 |
| 设计系统 | Material 3，配色由 `@material/material-color-utilities` 生成 |
| 动效 | GSAP、共享弹簧系统、Lottie |
| 富文本 | remark / rehype、`rehype-sanitize`、Tiptap |
| 图片 | `sharp` 服务端优化、Service Worker 缓存 |

目录职责与修改入口见[架构导读](docs/architecture-guide.md)。

## 配置

以下变量均可省略；默认后端是生产服务。

| 变量 | 默认值 | 作用 |
| --- | --- | --- |
| `PICPONY_UPSTREAM_ORIGIN` | `https://api.picpony.top` | 后端地址，仅接受裸 HTTP(S) 源 |
| `PICPONY_DERPI_ORIGIN` | `https://trixiebooru.org/api/v1/json` | Derpibooru 图源 API |
| `NEXT_PUBLIC_BUILD_ID` | 构建时间戳 | Service Worker 构建标识，CI 可传提交哈希 |
| `NEXT_PUBLIC_PICPONY_TAIWAN_MEDIA_ORIGIN` | `https://api.picponycdn.top:14705` | [台湾中转](docs/request-lines.md#deploy-the-taiwan-relay)的公开 HTTPS 源；构建时设为 `off` 可停用 |
| `PICPONY_TAIWAN_MEDIA_TOKEN` | 未设置 | 台湾中转流量管理令牌，自动部署时通过同名 Actions Secret 安装；手动部署在网站服务端运行时配置，不得传给浏览器 |
| `PICPONY_SERVER_MEMO_TTL_MS` | 未设置 | 覆盖服务端缓存时长；测试可设为 `0` |

## 验证

提交前运行 `bun run check`。浏览器回归使用 `bun run test:browser`；Windows 需要 Edge 与 Python 依赖（见 [tests/browser/requirements.txt](tests/browser/requirements.txt)）。

图片详情和弹层改动还需 `bun run test:hero` 与 `bun run test:overlays`。其他专项检查见 [AGENTS.md](AGENTS.md#stack-and-commands) 和[性能文档](docs/performance.md)。

## 部署

```bash
bun run build
bun run package:standalone
```

产物位于 `dist/picpony-front-<平台>-<架构>/`。进入产物目录后启动：

```bash
node server.js
```

产物包含 `.next/static`、`public` 和 `sharp` 平台库，只能在构建时的平台运行。Linux 生产包需在 Linux 上构建。

当前为单进程模型。多副本部署前须接入共享缓存和限流，见[部署约束](docs/architecture-guide.md#deployment)。

### 正式上线与切流待办

部署新版 `picpony-front` 到测试环境后：

1. 移除临时覆盖 `/robots.txt` 的 Nginx 配置（`robots.conf`），改由内置 [app/robots.ts](app/robots.ts) 提供规则（已包含 `/_next/image` 及内部路径限制，并放行 `/s/` 与 `/api/v1/share-links/` 分享预览抓取）。
2. 确认流量完全切换至 `/api/*` 后，收紧对应 WAF 路径放行规则，移除旧路径兼容别名（`/relay`、`/upload/submit`、`/search-api/*`）。
3. 明确以图搜图（`/api/search/*` 转发至后端 `/search-api/*`）方案：若继续提供服务，在后端入口补齐上游代理；若已下线，则移除前端入口。

正式站从旧版 PHP 切流至 Next.js 前及切流时：

1. 将测试环境的 Nginx 代理模板（upstream keepalive、WebSocket/SSE 无缓冲、图片优化缓存与 `/sw.js` 禁缓存规则）迁移至生产站点，下线旧版 PHP 及遗留站点配置；切流前确认 `/nfc/` 与 `/.well-known/assetlinks.json` 是否仍需保留。
2. 将测试环境的按站点 WAF 路由放行与频率限制策略同步至生产站点；旧版 PHP 彻底下线后，清理全局 WAF 白名单中的历史遗留项。
3. 复核中继域名的 Nginx 代理与 WAF 配置（放行合法 `/relay` 请求、检查 TLS 与长连接配置），并清理不再使用的历史 WAF 站点项。

## 文档

[文档索引](docs/README.md) · [全局约束](AGENTS.md) · [文档写作规范](docs/writing-guide.md)

<p align="center">
  <img src="./assets/readme/footer.svg" width="100%" alt="PicPony：每一张图，都值得被好好看见。">
</p>

README 展示作品来自 Derpibooru，版权归各自作者所有。
