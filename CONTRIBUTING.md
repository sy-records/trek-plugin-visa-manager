# Contributing

English · [简体中文](CONTRIBUTING.zh-CN.md) · [Setup](README.md#setup)

Run these commands from the root of this repository. We recommend Node.js 24 and npm. This checkout includes the TREK SDK and Playwright as development dependencies.

[Local development](#local-development) · [Test and package](#test-and-package) · [Release a version](#release-a-version) · [Troubleshooting releases](#troubleshooting-releases)

## Local development

```sh
npm install
npm run dev
```

Open [localhost:4317/preview](http://localhost:4317/preview). The dev script builds the UI and starts the SDK preview server. If the port is busy, run `PORT=4318 npm run dev` and open the new port. Local records stay in `.trek-dev/` and are excluded from the archive.

### Test Hong Kong and Macao permits

Create `dev-fixtures.json` at the repository root to enable permits in the preview.

```json
{
  "config": {
    "hong_kong_macau_enabled": true
  }
}
```

Restart the server and reload the entire preview page after editing the file. Check that **HK & Macao permits** and **HK & Macao crossings** appear. Set the flag to `false` to hide both tabs, then enable it again to check that records persist. These settings only affect the local preview.

### Test the interface language

To switch to Simplified Chinese, select the **top** frame in the preview page's developer console and run the following snippet.

```js
document.getElementById('f').contentWindow.postMessage(
  { ...ctx(), locale: 'zh-CN' },
  '*'
);
```

Use `en` to switch back. Reloading the preview or receiving a new host context can reset the language to English. In a TREK instance, change the interface language directly.

## Test and package

| Command | What it checks or produces |
| --- | --- |
| `npm test` | SQLite business rules, permissions, translations, packaging and version PRs |
| `npm run test:browser` | UI build and desktop and mobile checks against a temporary database |
| `npm run validate` | UI build and TREK SDK validation |
| `npm run pack` | UI build and `visa-manager.zip` in the repository root |

The browser test uses Chromium or Google Chrome. If neither is installed, run `npx playwright install chromium` first. It covers loading, empty states, retries, saving forms, trip sharing and touch interactions.

If the plugin shrinks into the top-left corner in Chrome device mode, see [Chromium's iframe scaling issue](https://issues.chromium.org/issues/590532657). Select **Responsive**, keep the phone's viewport dimensions, choose **⋮ → Add device pixel ratio**, match the display's DPR and reload.

The pack script embeds scripts and styles in `client/index.html` so WebKit can load the page inside TREK's sandbox. Upload `visa-manager.zip` under **Admin → Plugins** to install the local build. For dev-link, set `TREK_PLUGINS_DEV_LINK=1` on a development instance, unpack the archive and link the extracted directory so the SDK has already expanded `<!-- trek:ui -->`.

## Release a version

The [Release workflow](https://github.com/sy-records/trek-plugin-visa-manager/actions/workflows/release.yml) prepares the version PR, runs tests and inlines client assets. It uses [`simps/trek-plugin-action@v1`](https://github.com/marketplace/actions/trek-plugin) to validate, package, sign and submit the plugin.

### Preview

Open **Actions → Release → Run workflow** on `main`. Enter a higher stable version such as `1.2.1` or `v1.2.1`. Select `dry_run` and start the workflow. Review the version diff in the log and the size and SHA-256 in the summary. A preview requires no secrets and creates no branch, PR, tag or release.

### Before the first release

Add these two [Actions secrets](https://github.com/sy-records/trek-plugin-visa-manager/settings/secrets/actions) to the repository.

| Name | Value |
| --- | --- |
| `TREK_RELEASE_TOKEN` | A GitHub user token that can push branches and tags, open PRs and create releases here, update the publishing account's registry fork and open PRs against [TREK-Plugins](https://github.com/liketrek/TREK-Plugins). |
| `TREK_SIGNING_KEY` | The existing Ed25519 private key in `~/.trek-plugin/signing.key`. Copy the complete PEM including the header, footer and line breaks. Keep a secure backup. |

The workflow uses the user token for both PRs. Leave `GITHUB_TOKEN` read-only and **Allow GitHub Actions to create and approve pull requests** off. For a classic PAT, [`public_repo`](https://docs.github.com/en/apps/oauth-apps/building-oauth-apps/scopes-for-oauth-apps) covers all public repositories the account can write to.

### Create and merge the version PR

1. Clear `dry_run` and run the workflow. Review the `release/vX.Y.Z` PR linked in the summary. It should only change the current version in `package.json`, `trek-plugin.json`, `README.md` and `README.zh-CN.md`.
2. Merge into `main`. The workflow verifies the merge, runs tests, builds and signs `plugin.zip`, creates a tag and GitHub Release, uploads the package and submits the registry PR. Closing the version PR without merging skips publication.
3. Check the summary for the release, SHA-256 and registry PR. The GitHub Release is available immediately. The TREK registry updates when its maintainers merge the PR.

## Troubleshooting releases

- **A version PR is open.** Resolve an outstanding release first. A retry can reuse a matching branch and PR. Review the remote state if `main` has advanced, branch contents differ or the tag already exists.
- **Version checks failed.** Check the current version in all four files. Keep feature changes in separate PRs and preserve historical upgrade notes and TREK compatibility requirements.
- **Upload succeeded but registry submission failed.** Choose **Re-run failed jobs** on the original merge run with the same commit, SDK and build inputs. The Action checks the uploaded ZIP, repeats preflight and reuses an existing registry PR. Investigate a conflicting tag, a different package or a registry PR closed without merging before retrying.
