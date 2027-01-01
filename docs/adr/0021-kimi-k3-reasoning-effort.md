# ADR-0021: Kimi K3 with a reasoning effort, replacing the retired K2 series

- Status: Accepted
- Date: 2027-01-01
- Supersedes in part: ADR-0003 (default model, the `thinking` field, the `max_tokens` value) and
  ADR-0015 (the Moonshot-specific field and the eval matrix)

## Context

Moonshot retired the whole K2 series.
`GET /v1/models` for the household key lists only `kimi-k3`, `kimi-k3.1-pro`,
`kimi-k3.1-pro-highspeed` and `kimi-k3.2-flash`, so every call with the old default fails.

From the platform documentation (platform.kimi.ai), checked with real calls on 2027-01-01:

- K3 models always think; the `thinking` field is not supported.
- `reasoning_effort` replaces it: `low`, `high` or `max` for `kimi-k3.1-pro` (default `max`),
  `low` to `max` including `medium` and `xhigh` for `kimi-k3.2-flash`.
- `response_format: { type: 'json_object' }` works.
- Thinking tokens count against `max_tokens`.

A one-off script read 8 stored receipts (224 lines), scored against the store's own digital
receipt data on exact text and amount. All models got all 8 totals.

| Model           | Effort | Lines correct | Slowest |
| --------------- | ------ | ------------- | ------- |
| `kimi-k3.1-pro` | `low`  | 219/224       | 62 s    |
| `kimi-k3.2-flash` | `low` | 214/224      | 16 s    |
| `grok-4.7`      | `low`  | 219/224       | 63 s    |
| `grok-4.6`      | (not set) | 218/224    | 93 s    |
| `grok-4.3`      | `low`  | 208/224       | —       |
| `grok-4.3`      | `none` | 205/224       | —       |

## Decision

- `KIMI_MODEL` defaults to `kimi-k3.1-pro`.
- `KIMI_THINKING` is removed. `KIMI_REASONING_EFFORT` (default `low`) is sent as the top-level
  `reasoning_effort` field, for Kimi only. A `KIMI_THINKING` left in an environment is ignored.
- For Kimi, the client adds 14,000 tokens of reasoning headroom to every `max_tokens`, so the
  callers' budgets keep meaning the size of the answer. Extraction becomes 20,000, which is what
  was measured. The Grok request body is unchanged.
- A `KIMI_MODEL` starting with `kimi-k2` logs a `warn` at start-up when Kimi is in use. It does
  not stop the app, which still shows receipts and lists without a working LLM.
- The Grok default and the choice of provider per purpose are not changed here.

## Consequences

- An `.env` that sets `KIMI_MODEL=kimi-k2.6` overrides the new default and must be edited.
- Calls are slower and use more output tokens than K2 without thinking.
- The price of `kimi-k3.1-pro` was not readable on the platform; `kimi-k3.2-flash` measured about
  0.003 USD per receipt, `grok-4.7` about 0.035 and `grok-4.6` about 0.054.
- `npm run eval:extraction` was not run (`eval/receipts` was not available on the machine that made
  this change), so there is no committed results file for the new default. This is an exception
  from ADR-0014; the next eval run sets the baseline.

## Alternatives considered

- `kimi-k3.2-flash`: faster and cheap, but five lines worse on the same receipts.
- The default effort (`max`): more thinking tokens and latency on a task `low` reads as well as
  the best alternative.
- A config error for a `kimi-k2*` model: takes the whole app down for a setting that only breaks
  reading and proposals.
