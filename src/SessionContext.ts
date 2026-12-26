import {z} from "zod";
import type {Config} from "./app-server/v2";
import type {SessionState} from "./CodexAcpServer";
import type {CodexAppServerClient} from "./CodexAppServerClient";

/** Rexa's method that says where Codex compacts a session on its own, see `docs/session-context.md`. */
export const SESSION_CONTEXT_METHOD = "_sh.rexa/session/context";
/** Advertised in the `_meta` of the initialize response's agent capabilities, on v1 and v2. */
export const SESSION_CONTEXT_CAPABILITY_KEY = "sh.rexa/sessionContext";

export const sessionContextParamsParser = z.object({
    sessionId: z.string().min(1),
}).passthrough();

export type SessionContextRequest = {
    sessionId: string;
};

export type SessionContextResponse = {
    /** The window of the last `usage_update`; null before Codex reported one. */
    window: number | null;
    /** The used tokens at which Codex compacts; null when the window or the rule is not known. */
    autoCompact: {at: number} | null;
};

/** The share of a model's window Codex compacts at, and the share it reports as `modelContextWindow`. */
const AUTO_COMPACT_PERCENT = 90;
const REPORTED_WINDOW_PERCENT = 95;

/** Codex reports no limit, so this reads the configuration and applies Codex's own rule to it. */
export async function readSessionContext(
    sessionState: Pick<SessionState, "cwd" | "modelContextWindow">,
    codexClient: Pick<CodexAppServerClient, "configRead">,
): Promise<SessionContextResponse> {
    const window = sessionState.modelContextWindow;
    if (window === null || window <= 0) return {window: null, autoCompact: null};
    const {config} = await codexClient.configRead({cwd: sessionState.cwd, includeLayers: false});
    const at = autoCompactLimit(window, config);
    return {window, autoCompact: at === null ? null : {at}};
}

/** `ModelInfo::auto_compact_token_limit` in Codex: 90% of the model's window, or a smaller configured limit. */
function autoCompactLimit(
    window: number,
    config: Pick<Config, "model_auto_compact_token_limit" | "model_auto_compact_token_limit_scope">,
): number | null {
    // This scope leaves the prompt's fixed prefix out of the count, and Codex reports no size for it.
    if (config.model_auto_compact_token_limit_scope === "body_after_prefix") return null;
    const modelLimit = Math.round(window * AUTO_COMPACT_PERCENT / REPORTED_WINDOW_PERCENT);
    const configured = config.model_auto_compact_token_limit;
    return configured == null ? modelLimit : Math.min(Number(configured), modelLimit);
}
