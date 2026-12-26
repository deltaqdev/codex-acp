import {afterEach, describe, expect, it, vi} from "vitest";
import type {Config} from "../../app-server/v2";
import {SESSION_CONTEXT_METHOD} from "../../SessionContext";
import {connectSession, cwd, sessionId, type PromptSession} from "./v2-prompt-harness";

/** What Codex reports for a model with a 272,000 token window. */
const REPORTED_WINDOW = 258_400;

type LimitConfig = Partial<Pick<Config, "model_auto_compact_token_limit" | "model_auto_compact_token_limit_scope">>;

describe.each([1, 2] as const)("_sh.rexa/session/context over ACP v%i", version => {
    let client: PromptSession;
    afterEach(() => client?.connection.close());

    async function connect(config: LimitConfig, window: number | null = REPORTED_WINDOW) {
        client = await connectSession(version);
        const readConfig = vi.fn(async (_params: unknown) => ({config, origins: {}, layers: null}));
        client.setCodexResponse("config/read", readConfig);
        const breakdown = {
            totalTokens: 90_000, inputTokens: 90_000, cachedInputTokens: 0, cacheWriteInputTokens: 0,
            outputTokens: 0, reasoningOutputTokens: 0,
        };
        client.emit({
            method: "thread/tokenUsage/updated",
            params: {threadId: sessionId, turnId: "turn-0", tokenUsage: {total: breakdown, last: breakdown, modelContextWindow: window}},
        });
        await client.waitForNotifications();
        return readConfig;
    }

    it.each<[string, LimitConfig, number | null]>([
        ["90% of the model's window without a configured limit", {}, 244_800],
        ["a smaller configured limit", {model_auto_compact_token_limit: 100_000 as unknown as bigint}, 100_000],
        ["90% under a configured limit that is higher", {model_auto_compact_token_limit: 270_000 as unknown as bigint}, 244_800],
        ["nothing when the limit leaves out the prefix", {model_auto_compact_token_limit_scope: "body_after_prefix"}, null],
    ])("answers %s", async (_name, config, at) => {
        const readConfig = await connect(config);

        expect(await client.request(SESSION_CONTEXT_METHOD, {sessionId}))
            .toEqual({window: REPORTED_WINDOW, autoCompact: at === null ? null : {at}});
        expect(readConfig).toHaveBeenCalledWith({cwd, includeLayers: false});
    });

    it("answers nulls before Codex reported a window", async () => {
        const readConfig = await connect({}, null);

        expect(await client.request(SESSION_CONTEXT_METHOD, {sessionId})).toEqual({window: null, autoCompact: null});
        expect(readConfig).not.toHaveBeenCalled();
    });

    it("refuses an unknown session and malformed params", async () => {
        await connect({});

        await expect(client.request(SESSION_CONTEXT_METHOD, {sessionId: "other"})).rejects.toMatchObject({code: -32002});
        await expect(client.request(SESSION_CONTEXT_METHOD, {sessionId: ""})).rejects.toMatchObject({code: -32602});
    });
});
