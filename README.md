# dsh-bigmodel-balance

A [DeepSeek Harness](https://github.com/deepseek-ai) plugin that shows the remaining balance of your LLM provider accounts without leaving the app.

## Features

- A chip in the conversation composer dock follows the model your current session has selected: use DeepSeek and it shows the DeepSeek balance, switch to another supported provider and it follows.
- Click the chip to open a card panel: remaining amount, quota bar, last check time, refresh button, and settings.
- Auto refresh every 5 minutes by default (configurable 1–1440 minutes); manual refresh on demand.
- Network failures keep the last successful value; authentication or parse failures show an explicit error.
- A card turns orange below 20% remaining and red at zero. A zero balance is still a valid key.

## Supported providers

| Provider | Balance endpoint | Currency |
|---|---|---|
| DeepSeek | `api.deepseek.com /user/balance` | CNY (multi-wallet, `total_balance`) |
| SiliconFlow | `api.siliconflow.cn/.com /v1/user/info` | CNY (.cn) / USD (.com) |
| OpenRouter | `openrouter.ai /api/v1/credits` | USD |
| StepFun | `api.stepfun.com /v1/accounts` | CNY |

## Privacy and security

- API keys are stored in the local DeepSeek Harness credential store as plugin-owned records. They never appear in plugin configuration, in the UI, or in session logs.
- A key is only ever sent to the official endpoint of the provider it belongs to. The base URL you enter is used to recognize the provider; a URL that does not match a known provider domain is rejected and no request is sent.
- Balance queries run on your machine; only the provider's own account endpoint is contacted.

## Zero-setup detection

The plugin finds credentials already configured in your DSH profile and shows
their balances without any setup: `DEEPSEEK_API_KEY`, `OPENROUTER_API_KEY`,
`SILICONFLOW_API_KEY`, `STEPFUN_API_KEY`. Those providers appear as read-only
rows marked ambient; adding a provider manually in Settings overrides them.

## Usage

1. Install the plugin, then click the balance chip in the composer dock and open **Settings**.
2. Add a provider: display name, base URL (for example `https://api.deepseek.com`), and your API key.
3. Optionally pick which provider the dock chip shows and the auto-refresh interval.
4. Removing a provider deletes its stored key.

## Install

- From the plugin market: add `https://qiehk2012.github.io/dsh-bigmodel-balance/market/index.json` under **Plugins → Discover → Add index source**, then install **Provider balance**.
- From npm: `npm i -g` is not required; DeepSeek Harness → Plugins → Add plugin → paste the npm spec `dsh-bigmodel-balance`.
- From a local directory: Plugins → Add plugin → pick this directory.

## Development

```
node --test --test-timeout=10000 test.mjs
```

## License

MIT
