# 贡献说明

[English](CONTRIBUTING.md) | 简体中文

[返回 README](README.zh-CN.md)

## 通过 GitHub Actions 发布

插件仓库负责版本 PR、测试和 WebKit 资源内联。工作流通过 [`simps/trek-plugin-action@v1`](https://github.com/simps/trek-plugin-action) 完成校验、打包、签名和市场提交。

如果两个项目还在本地，可将它们放在同一父目录，使用 Node.js 24 和 npm 在插件目录演练。以下命令只生成预览安装包。

```sh
npm install
npm run build
mkdir -p .trek-dev
preview=$(mktemp -d .trek-dev/preview.XXXXXXXX)
node scripts/pack.mjs --stage "$preview/visa-manager"
INPUT_DIRECTORY="$preview/visa-manager" INPUT_COMMAND=validate node ../trek-plugin-action/index.mjs
INPUT_DIRECTORY="$preview/visa-manager" INPUT_COMMAND=pack node ../trek-plugin-action/index.mjs
```

在[插件仓库](https://github.com/sy-records/trek-plugin-visa-manager)打开 **Actions → Release → Run workflow**，选择 `main`，输入更高的正式版本号，例如 `1.2.1` 或 `v1.2.1`。勾选 `dry_run` 可预览差异、跑测试并校验安装包。演练无需密钥，也不会修改远端仓库。

首次正式运行前，在 [Actions Secrets](https://github.com/sy-records/trek-plugin-visa-manager/settings/secrets/actions) 配置以下两项。

| 密钥名 | 内容 |
| --- | --- |
| `TREK_RELEASE_TOKEN` | 发布账号的 GitHub 个人访问令牌。需能在本仓库推送分支和标签、创建 PR 和 Release，更新该账号的 TREK-Plugins fork，并向 `liketrek/TREK-Plugins` 提交 PR。 |
| `TREK_SIGNING_KEY` | 已用于签名的 `~/.trek-plugin/signing.key` 完整 PEM 内容，保留首尾标记和换行。请妥善备份原密钥。 |

1. 取消勾选 `dry_run` 后运行。检查 `release/vX.Y.Z` 版本 PR，它只更新中英文 README、`package.json` 和 `trek-plugin.json` 中的当前版本号。功能改动请单独提交。
2. 将版本 PR 合并到 `main`。工作流会校验合并提交，运行测试，打包内联资源，再通过 `trek-plugin publish` 签名、创建标签和 Release，并提交市场 PR。关闭但未合并的 PR 不会发布。
3. 遇到临时故障，在合并触发的运行记录中选择 **Re-run failed jobs**。如果 Release 已存在，工作流会下载 `plugin.zip` 与构建产物比对，重新预检，确认没有重复的市场 PR 后再提交。标签指向冲突或包内容不一致时会停止。市场版本在维护者合并市场 PR 后更新。

## 从当前仓库构建并安装

UI 可从插件源码构建；校验和打包可安装的插件仍需 TREK 插件 SDK。

在 TREK 仓库根目录安装工作区及 SDK 依赖：

```sh
npm ci
npm ci --prefix plugin-sdk
npm run build --prefix plugin-sdk
```

然后校验并打包：

```sh
npm run validate --prefix plugins/visa-manager
npm run pack --prefix plugins/visa-manager
```

生成 `plugins/visa-manager/visa-manager.zip`。在已设置 `TREK_PLUGINS_ENABLED=1` 的实例中，打开 **管理面板 → 插件 → 上传插件**，上传安装包，启用并确认三项权限，随后从导航中的 **Passports & Visas** 打开。

`npm run pack` 将本地样式和脚本嵌入安装包的 `client/index.html`，确保 WebKit 在 TREK 的沙箱中可以加载完整界面。开发时仍可分文件编辑。服务端 SDK 由宿主在运行时提供。

### 测试港澳通行证开关

在 TREK 后台打开 **管理面板 → 插件**，找到 **Passports & Visas**，打开插件行右侧的 **⋯ → 实例设置**。勾选 **Enable Hong Kong & Macao permit management** 并保存；插件重启后重新打开页面，应显示“港澳通行证”和“港澳出入境记录”标签。取消勾选并保存后，两项标签应隐藏；已有记录会保留，重新启用后仍可查看。

本地预览可在插件根目录创建 `dev-fixtures.json`，用布尔配置模拟启用或关闭：

```json
{
  "config": {
    "hong_kong_macau_enabled": true
  }
}
```

将值改为 `false` 可模拟关闭。修改后重启预览服务，再刷新整个 `/preview` 页面。此文件只用于本地预览，不会更改 TREK 后台的实例设置。

## 本地预览

```sh
npm run dev --prefix plugins/visa-manager
```

访问 [http://localhost:4317/preview](http://localhost:4317/preview)。该命令会先重建仓库 SDK 和插件 UI。开发记录保存在 `.trek-dev/`，不会进入安装包。

修改 SDK 预览代码后，需要重启服务并整页刷新 `/preview`；仅刷新 iframe 无法更新外层的确认弹窗逻辑。预览响应不使用浏览器缓存，并会检测服务重启。

测试简体中文时，在预览页面开发者工具的 **top** 控制台执行：

```js
document.getElementById('f').contentWindow.postMessage(
  { ...ctx(), locale: 'zh-CN' },
  '*'
);
```

将 `zh-CN` 改为 `en` 可恢复英语。刷新页面或收到新的宿主上下文后，预览可能恢复英语。完整 TREK 实例中，直接将 TREK 的界面语言设置为简体中文即可。

开发实例如需 dev-link，可设置 `TREK_PLUGINS_DEV_LINK=1`，解压构建后的安装包并链接解压目录。安装包中的 `<!-- trek:ui -->` 已展开，原始源码 HTML 尚未展开。

## 检查

业务及权限测试使用 Node 内置 SQLite，需要 Node **22.22.2+** 或当前 TREK 仓库支持的其他 Node 版本：

```sh
npm test --prefix plugins/visa-manager
```

浏览器检查还需要仓库中的 Playwright，以及已安装的 Chromium 或 Google Chrome：

```sh
npm run build --prefix plugins/visa-manager
node plugins/visa-manager/test/browser-smoke.cjs
```

浏览器检查会将插件复制到临时目录，使用独立数据库，覆盖语言回退与切换、表单保存、新旧护照关联、获批与拒签结果、生成关联签证、不同出入境地点、取消删除、持久化及手机布局。

如果在 Chrome 设备模式下只有插件缩在左上角，先检查 [Chromium 的 iframe 缩放问题](https://issues.chromium.org/issues/590532657)。在设备工具栏选择「自适应」，保留手机视口尺寸，通过「⋮ → 添加设备像素比」将 DPR 设为当前显示器的值（例如 Retina 屏幕通常为 2），然后刷新页面。可在关闭设备模式、页面缩放为 100% 时用 `window.devicePixelRatio` 查看该值。
