# 仓库维护约定

本仓库存放模型测试产物，通过 Cloudflare Workers 静态资产发布。

## 发布模型

`public/` 是唯一发布源。构建时 `scripts/build.mjs` 递归扫描 `public/`，把全部文件原样复制到 `dist/`，并为每个 `.html` / `.htm` 生成首页卡片和规范地址。清单与卡片都在构建时生成，不维护手写索引。

| 产物形态 | 放置位置 | 规范地址 |
| --- | --- | --- |
| 单个 HTML | `public/<path>.html` | `/<path>` |
| 目录站点 | `public/<dir>/index.html` | `/<dir>/` |
| 非 HTML 资源 | `public/` 下任意位置 | 保持原相对路径 |

- 原始 `.html` / `.htm` 地址由平台 307 重定向到去除扩展名的规范地址。
- 卡片标题取 HTML 的第一个 `<title>`，缺失时用去扩展名的文件名；摘要取可选的 `<meta name="description">`。
- `public/index.html`、`public/index.htm`、`public/404.html`、`public/404.htm`（不区分大小写）由构建生成，是保留路径。
- 两个文件映射到同一规范地址时构建报错并指出冲突，例如 `a.html` 与 `a.htm`，或 `a.html` 与无扩展名的 `a`；重命名其一。
- 3 个及以上产物时，首页显示搜索框，可按标题、目录、文件名和摘要筛选。
- 索引在构建时生成，不在请求时列出目录；修改 `public/` 后必须重新构建并部署。接入 Workers Builds 后，推送到 `main` 会自动完成。
- `public/` 下的内容都会公开，不放密钥或私密文件。

## 目录职责

- `scripts/build.mjs`：复制资源、提取元数据、生成首页与 404 页、计算规范地址并校验保留路径和地址冲突。
- `scripts/build.test.mjs`：覆盖上述构建规则。
- `dist/`：构建输出，不提交，不手改。
- `wrangler.jsonc`：Worker 名称与静态资产路由配置。
- `package.json`、`pnpm-lock.yaml`、`pnpm-workspace.yaml`：脚本、Wrangler 版本与依赖安装许可。

## 本地命令

需要 Node.js 22.19.0 及以上版本与 pnpm。

```sh
pnpm install
pnpm dev      # 构建并启动 wrangler dev，本地预览 127.0.0.1:8787
pnpm build    # 只构建到 dist/
pnpm test     # 运行构建脚本测试
pnpm check    # 测试 + 构建 + wrangler deploy --dry-run（不上传）
pnpm deploy   # 构建后部署，需要先执行 pnpm exec wrangler login
```

## Cloudflare Workers Builds

- 仓库 `shizukunatsuki/model-test`，生产分支 `main`。
- Worker / 项目名称 `model-test`，与 `wrangler.jsonc` 的 `name` 保持一致。
- Build command：`pnpm build`
- Deploy command：`pnpm exec wrangler deploy`
- Preview command：`pnpm exec wrangler versions upload`。创建表单必填此项，即使关闭“启用预览构建”；开启预览构建后，该命令只上传 Worker 版本，不替换生产部署。
- Root directory：`/`，即仓库根目录，保持界面默认值。

`wrangler.jsonc` 配置静态资产目录 `./dist`、`html_handling: auto-trailing-slash` 和 `not_found_handling: 404-page`。修改这些选项会改变规范地址与 404 行为，必须同步更新本文件的发布规则和测试。

## 修改边界

- 生成逻辑只改 `scripts/build.mjs`，并同步维护 `scripts/build.test.mjs`；不手改 `dist/`，不硬编码产物列表。
- 未经明确要求，不执行 commit、push、强制推送或改写 Git 历史。
- 文档分工：`README.md` 只保留仓库简介，不改写；维护规则只写在本文件；仓库文档不添加外部链接。
