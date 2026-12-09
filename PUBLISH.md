# Publishing dsh-bigmodel-balance

The package is release-ready. Two steps remain after the local ones.

## 1. Publish to npm

The name `dsh-bigmodel-balance` is free on npm. This machine uses the
npmmirror registry for installs, so publish explicitly to npmjs:

```bash
npm login --registry=https://registry.npmjs.org
npm publish --registry=https://registry.npmjs.org --access public
```

Verify:

```bash
npm view dsh-bigmodel-balance version --registry=https://registry.npmjs.org
```

## 2. Host the market index

`market/index.json` is a validated `format: 1` plugin market index (checked with
`parseMarketIndex`). Host it at any HTTPS URL without redirects, for example
GitHub Pages or a raw gist:

- https://<user>.github.io/<repo>/index.json
- or `git` source: replace `source` in the version with
  `{ "type": "git", "url": "https://github.com/<user>/<repo>.git", "commit": "<40-hex sha>" }`

Users then open **Plugins → Discover → Add index source** and paste the URL;
the plugin appears as **供应商余额 / Provider balance**.

## Before the next release

1. Bump `version` in `package.json` and in `market/index.json`'s `versions`.
2. Keep `engines.dsh` at a prerelease-aware range (`>=0.2.2-rc.1`), otherwise the
   market's compatibility check rejects prerelease DSH builds.
3. `npm pack --dry-run` must list exactly the `files` entries.
4. The package name, `client.js`'s `window.__ModuleLoader__.load({ id })`, and
   `cordis.patch.yml`'s row `name` must stay identical.
5. Diagnostics are off by default; `DSH_BIGMODEL_BALANCE_DIAG=1` (Host) and
   `window.__DSH_BIGMODEL_BALANCE_DIAG__ = true` (page) turn them on.
