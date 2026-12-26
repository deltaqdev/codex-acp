# Session context

A Rexa fork patch: `_sh.rexa/session/context` says where Codex compacts a
session on its own, which no ACP message carries. The client asks when it shows
the number. Served on ACP v1 and v2.

## Capability

`initialize` advertises it, on every connection:

- v1: `agentCapabilities._meta["sh.rexa/sessionContext"] = {}`
- v2: `capabilities._meta["sh.rexa/sessionContext"] = {}`

## Request

```json
{"sessionId": "<session>"}
```

## Answer

```json
{"window": 258400, "autoCompact": {"at": 244800}}
```

- `window`: the size of the last `usage_update`. `null` before Codex reported one.
- `autoCompact.at`: the used tokens at which Codex compacts.

Codex reports no limit, so the adapter reads the configuration (`config/read`
in the session's directory) and applies Codex's own rule: 90% of the model's
window, or `model_auto_compact_token_limit` when that is smaller. The window
Codex reports is 95% of the model's, so 90% of the model's is 18/19 of it.

`autoCompact` is `null` when the window is not known yet, and when
`model_auto_compact_token_limit_scope` is `body_after_prefix`: that limit leaves
the prompt's fixed prefix out of the count, and Codex reports no size for it.

## Errors

| Case | Code |
| --- | --- |
| Session not open on this connection | `-32002` |
| No `sessionId` | `-32602` |
