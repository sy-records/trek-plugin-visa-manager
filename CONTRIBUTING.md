# Contributing

English | [简体中文](CONTRIBUTING.zh-CN.md)

[Back to the README](README.md)

## Release from GitHub Actions

This repository handles the version PR, tests and WebKit asset inlining. The workflow uses [`simps/trek-plugin-action@v1`](https://github.com/simps/trek-plugin-action) to validate, pack, sign and submit the plugin.

To preview a local build with Node.js 24 and npm, place both projects in the same parent directory and run these commands from the plugin directory.

```sh
npm install
npm run build
mkdir -p .trek-dev
preview=$(mktemp -d .trek-dev/preview.XXXXXXXX)
node scripts/pack.mjs --stage "$preview/visa-manager"
INPUT_DIRECTORY="$preview/visa-manager" INPUT_COMMAND=validate node ../trek-plugin-action/index.mjs
INPUT_DIRECTORY="$preview/visa-manager" INPUT_COMMAND=pack node ../trek-plugin-action/index.mjs
```

In the [plugin repository](https://github.com/sy-records/trek-plugin-visa-manager), open **Actions → Release → Run workflow** on `main`. Enter a higher stable version such as `1.2.1` or `v1.2.1`. Select `dry_run` to preview the diff, run tests and validate the package without secrets or remote changes.

Before the first real run, configure these [Actions secrets](https://github.com/sy-records/trek-plugin-visa-manager/settings/secrets/actions).

| Secret | Value |
| --- | --- |
| `TREK_RELEASE_TOKEN` | A GitHub personal access token that can push branches and tags, create PRs and releases here, update the publishing account's TREK-Plugins fork and open PRs against `liketrek/TREK-Plugins`. |
| `TREK_SIGNING_KEY` | The complete PEM from the existing `~/.trek-plugin/signing.key`, including the header, footer and line breaks. Keep a secure backup. |

1. Run with `dry_run` off. Review the `release/vX.Y.Z` PR. It updates only the current version in both READMEs, `package.json` and `trek-plugin.json`. Keep feature changes in separate PRs.
2. Merge into `main` to publish. The workflow checks the merge commit, tests and packs the plugin with inline assets, then runs `trek-plugin publish` to sign the package, create the tag and Release, and submit the marketplace PR. Closing without merging leaves the version unpublished.
3. For a transient failure, select **Re-run failed jobs** on the merge run. If the Release already exists, the workflow compares its `plugin.zip` to the build, runs preflight again and checks for an existing marketplace PR before submitting. A conflicting tag or changed package stops the run. The marketplace updates when its maintainers merge the PR.

## Build and install from this repository

Build the UI from this checkout. TREK's plugin SDK is still needed to validate and pack an installable archive.

From the TREK repository root, install the workspace and SDK dependencies:

```sh
npm ci
npm ci --prefix plugin-sdk
npm run build --prefix plugin-sdk
```

Then validate and pack the plugin:

```sh
npm run validate --prefix plugins/visa-manager
npm run pack --prefix plugins/visa-manager
```

This creates `plugins/visa-manager/visa-manager.zip`. In a TREK instance with `TREK_PLUGINS_ENABLED=1`, open **Admin → Plugins → Upload plugin**, upload the archive, then enable it and accept its three permissions. Open **Passports & Visas** from the navigation.

`npm run pack` embeds the local styles and scripts in the archive's `client/index.html` so WebKit can load the full page in TREK's sandbox. The development sources stay separate. TREK provides the server SDK at runtime.

### Testing the Hong Kong and Macao setting

In TREK, open **Admin → Plugins**, find **Passports & Visas**, and choose **⋯ → Instance settings** on its row. Enable **Enable Hong Kong & Macao permit management** and save. After the plugin restarts, reopen its page; the **HK & Macao permits** and **HK & Macao crossings** tabs should appear. Disable the setting and save to hide both tabs. Existing records are preserved and should appear again when the setting is re-enabled.

For local preview, create `dev-fixtures.json` in the plugin root and use a boolean to simulate the setting:

```json
{
  "config": {
    "hong_kong_macau_enabled": true
  }
}
```

Set the value to `false` to simulate the disabled state. Restart the preview service after editing the file, then reload the entire `/preview` page. This fixture only affects local preview; it does not change the instance setting stored by TREK.

## Local preview

```sh
npm run dev --prefix plugins/visa-manager
```

Open [http://localhost:4317/preview](http://localhost:4317/preview). The command rebuilds both the repository SDK and the plugin UI before starting the preview. Development records live in `.trek-dev/` and are excluded from the archive.

After updating SDK preview code, restart the preview service and reload the entire `/preview` page. Reloading only its iframe does not update the outer confirmation handler. The preview disables response caching and detects service restarts.

To test Simplified Chinese, open the preview page's developer console in the **top** frame and run:

```js
document.getElementById('f').contentWindow.postMessage(
  { ...ctx(), locale: 'zh-CN' },
  '*'
);
```

Use `en` to restore English. A page reload or a new host context can reset the preview to English. In a full TREK instance, select Simplified Chinese in TREK's language settings instead.

For dev-link on a development instance, set `TREK_PLUGINS_DEV_LINK=1`, unpack the built archive and link that extracted directory. The archive has already expanded the `<!-- trek:ui -->` marker; the raw source HTML has not.

## Checks

Business and ownership tests use Node's built-in SQLite. Use Node **22.22.2+**, or another Node version supported by this TREK checkout.

```sh
npm test --prefix plugins/visa-manager
```

The browser check requires the repository's Playwright dependency and an installed Chromium or Google Chrome:

```sh
npm run build --prefix plugins/visa-manager
node plugins/visa-manager/test/browser-smoke.cjs
```

It copies the plugin into a temporary directory and uses a separate database. It checks language fallback and switching, forms, archived-passport links, approval and refusal outcomes, approval-to-visa conversion, independent entry/departure locations, confirmation cancellation, persistence and mobile layout.

If only the plugin shrinks into the top-left corner in Chrome device mode, check [Chromium's iframe scaling issue](https://issues.chromium.org/issues/590532657). Select **Responsive**, keep the phone's viewport dimensions, and use **⋮ → Add device pixel ratio** to match the display's DPR (often 2 on Retina displays). Reload the page. To find the display's DPR, check `window.devicePixelRatio` with device mode off and page zoom at 100%.
