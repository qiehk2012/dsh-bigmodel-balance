# Provider balance

Show the remaining balance of your LLM provider accounts without leaving DeepSeek Harness.

## What it does

- A chip in the conversation composer dock follows the model your current session has selected: using DeepSeek shows the DeepSeek balance, switching to another supported provider moves the chip with it. When the selected model's provider is not supported, the chip falls back to your configured dock provider.
- Click the chip to open a card panel: one card per configured provider with remaining amount, quota bar, last check time, and a refresh button.
- The Host refreshes balances automatically (default every 5 minutes, configurable) and when you press Refresh. Network failures keep the last successful value; authentication or parse failures show an explicit error on the card.
- A card turns orange below 20% remaining and red at zero. A zero balance is still a valid key.

## Supported providers

| Provider | Balance endpoint | Currency |
|---|---|---|
| DeepSeek | `api.deepseek.com /user/balance` | CNY (multi-wallet, `total_balance`) |
| SiliconFlow | `api.siliconflow.cn/.com /v1/user/info` | CNY (.cn) / USD (.com) |
| OpenRouter | `openrouter.ai /api/v1/credits` | USD |
| StepFun | `api.stepfun.com /v1/accounts` | CNY |

## Privacy and security

- Your API keys are stored in the local DeepSeek Harness credential store as plugin-owned records. They never appear in plugin configuration, in the UI, or in session logs.
- A key is only sent to the official endpoint of the provider it belongs to. The base URL you enter is used to recognize the provider; a URL that does not match a known provider domain is rejected and no request is sent.
- Balance queries run on your machine; only the provider's own account endpoint is contacted.

## Zero-setup detection

If your DSH profile already stores `DEEPSEEK_API_KEY`, `OPENROUTER_API_KEY`,
`SILICONFLOW_API_KEY`, or `STEPFUN_API_KEY`, the plugin finds them and shows
those balances immediately, without any setup. Ambient rows are read-only;
configure the same provider manually in Settings to override one.

## Usage

1. After installing, click the balance chip in the composer dock, then **Settings**.
2. Add a provider: a display name, its base URL (for example `https://api.deepseek.com`), and your API key.
3. Optionally pick which provider the dock chip shows and the auto-refresh interval in minutes.
4. Remove a provider with the delete link under its card; this also deletes its stored key.

## Limitations

- Only the providers listed above are supported in this version. Other providers and proxies are rejected rather than queried.
- Balances are point-in-time reads of each provider's account API; usage between refreshes is not counted.
- The dock chip shows the provider you selected, not the model of the current session.
