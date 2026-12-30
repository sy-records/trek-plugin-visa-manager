# 贡献指南

[English](CONTRIBUTING.md) · 简体中文 · [安装与启用](README.zh-CN.md#安装与启用)

在本仓库根目录运行以下命令。推荐 Node.js 24 和 npm。依赖中已包含 TREK 插件 SDK 和 Playwright，开发插件只需克隆本仓库。

[本地开发](#本地开发) · [测试与打包](#测试与打包) · [发布版本](#发布版本) · [发布故障处理](#发布故障处理)

## 本地开发

```sh
npm install
npm run dev
```

打开 [localhost:4317/preview](http://localhost:4317/preview)。`npm run dev` 会先编译 UI，再启动 SDK 预览服务。端口被占用时可执行 `PORT=4318 npm run dev` 并访问对应端口。开发数据保存在 `.trek-dev/`，不会打进安装包。

### 测试港澳通行证

在根目录创建 `dev-fixtures.json`，使用模拟配置启用港澳通行证。

```json
{
  "config": {
    "hong_kong_macau_enabled": true
  }
}
```

修改后重启预览服务并刷新整个页面。启用时应出现「港澳通行证」和「港澳出入境记录」两个标签页。改为 `false` 后两个标签页隐藏，再次启用后原记录仍应可见。此文件只影响本地预览。

### 测试界面语言

在预览页面的开发者工具中选中 **top** 上下文，在控制台运行以下代码切换到简体中文。

```js
document.getElementById('f').contentWindow.postMessage(
  { ...ctx(), locale: 'zh-CN' },
  '*'
);
```

将 `zh-CN` 换为 `en` 可切回英语。刷新页面或收到新的宿主上下文后，预览可能恢复英语。在 TREK 实例中直接切换界面语言即可。

## 测试与打包

| 命令 | 用途 |
| --- | --- |
| `npm test` | 运行 SQLite 业务、权限、多语言、打包和版本 PR 测试 |
| `npm run test:browser` | 编译 UI，使用临时数据库检查桌面和手机界面 |
| `npm run validate` | 编译 UI，使用 TREK SDK 校验插件 |
| `npm run pack` | 编译 UI，在仓库根目录生成 `visa-manager.zip` |

浏览器测试使用已安装的 Chromium 或 Google Chrome。两者都没有时，先执行 `npx playwright install chromium`。测试覆盖加载、空数据、失败重试、表单保存、行程共享和触摸操作。

如果在 Chrome 设备模式下只有插件缩在左上角，可参考 [Chromium 的 iframe 缩放问题](https://issues.chromium.org/issues/590532657)。选择「自适应」，保留手机视口尺寸，通过「⋮ → 添加设备像素比」将 DPR 设为显示器的实际值，然后刷新。

`npm run pack` 将脚本和样式内联到 `client/index.html`，使 WebKit 能在 TREK 沙箱中加载页面。将 `visa-manager.zip` 上传至 **管理后台 → 插件** 即可本地安装。使用 dev-link 时，在开发实例设置 `TREK_PLUGINS_DEV_LINK=1`，解压安装包并链接解压目录，确保 SDK 已展开 `<!-- trek:ui -->`。

## 发布版本

[Release 工作流](https://github.com/sy-records/trek-plugin-visa-manager/actions/workflows/release.yml) 负责准备版本 PR、运行测试和内联资源。校验、打包、签名及市场提交由 [`simps/trek-plugin-action@v1`](https://github.com/marketplace/actions/trek-plugin) 完成。

### 预览

在 **Actions → Release → Run workflow** 选择 `main`，输入比当前版本高的正式版本号，如 `1.2.1` 或 `v1.2.1`。勾选 `dry_run` 并运行。日志展示版本差异，摘要列出安装包大小和 SHA-256。预览无需配置密钥，也不会创建分支、PR、标签或 Release。

### 首次发布前

在仓库的 [Actions Secrets](https://github.com/sy-records/trek-plugin-visa-manager/settings/secrets/actions) 添加两项密钥。

| 名称 | 内容 |
| --- | --- |
| `TREK_RELEASE_TOKEN` | 发布账号的 GitHub 用户令牌。需能在本仓库推送分支和标签、创建 PR 和 Release，更新个人市场 fork，并向 [TREK-Plugins](https://github.com/liketrek/TREK-Plugins) 提交 PR。 |
| `TREK_SIGNING_KEY` | 沿用 `~/.trek-plugin/signing.key` 中的 Ed25519 私钥。复制完整 PEM，保留首尾标记和换行，另行安全备份。 |

当前流程使用上述用户令牌创建 PR。内置 `GITHUB_TOKEN` 保持只读即可，仓库无需开启 **Allow GitHub Actions to create and approve pull requests**。使用 Classic PAT 时，公开仓库可选 [`public_repo`](https://docs.github.com/en/apps/oauth-apps/building-oauth-apps/scopes-for-oauth-apps)。该权限覆盖账号可写的所有公开仓库。

### 创建并合并版本 PR

1. 取消勾选 `dry_run`，再次运行工作流。检查摘要中的 `release/vX.Y.Z` 版本 PR。它只更新 `package.json`、`trek-plugin.json`、`README.md` 和 `README.zh-CN.md` 的当前版本号。
2. 将版本 PR 合并到 `main`。工作流会复核合并内容，重新测试和打包，签名并上传 `plugin.zip`，创建版本标签、GitHub Release 和市场 PR。直接关闭版本 PR 不会触发发布。
3. 在工作流摘要中查看 Release、SHA-256 和市场 PR。GitHub Release 发布后即可下载，市场版本要等 TREK-Plugins 维护者合并 PR 后才会更新。

## 发布故障处理

- **已有版本 PR**。优先处理已打开的版本 PR。相同版本和内容可复用已有分支及 PR。主干已更新、分支内容冲突或标签已存在时，请先核对远端状态。
- **版本校验失败**。检查四处当前版本号是否一致。功能改动请单独提交，保留 README 中的历史升级说明和 TREK 兼容版本。
- **已上传安装包，市场提交失败**。在原合并运行中选择 **Re-run failed jobs**，保持提交、SDK 和构建输入不变。Action 会核对已有安装包、重新预检并复用已有市场 PR。标签指向不同提交、安装包内容不同或市场 PR 已关闭且未合并时，请先排查原因。
