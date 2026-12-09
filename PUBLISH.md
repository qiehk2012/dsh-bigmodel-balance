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

## 2. Market index (live)

- Package: https://www.npmjs.com/package/dsh-bigmodel-balance
- Repository: https://github.com/qiehk2012/dsh-bigmodel-balance
- Index: https://qiehk2012.github.io/dsh-bigmodel-balance/market/index.json

The index is served by GitHub Pages from `market/index.json` (branch `main`,
root). Users open **Plugins → Discover → Add index source**, paste the index
URL, and install **供应商余额 / Provider balance**.

## Before the next release

1. Bump `version` in `package.json` and in `market/index.json`'s `versions`.
2. Keep `engines.dsh` at a prerelease-aware range (`>=0.2.2-rc.1`), otherwise the
   market's compatibility check rejects prerelease DSH builds.
3. `npm pack --dry-run` must list exactly the `files` entries.
4. The package name, `client.js`'s `window.__ModuleLoader__.load({ id })`, and
   `cordis.patch.yml`'s row `name` must stay identical.
5. Diagnostics are off by default; `DSH_BIGMODEL_BALANCE_DIAG=1` (Host) and
   `window.__DSH_BIGMODEL_BALANCE_DIAG__ = true` (page) turn them on.
