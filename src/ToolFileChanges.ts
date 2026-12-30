import path from "node:path";
import type {ClientCapabilities} from "@agentclientprotocol/sdk/unstable";
import type {ServerNotification} from "./app-server";
import type {FileUpdateChange} from "./app-server/v2";

/**
 * The `clientCapabilities._meta` key that asks for the files each `apply_patch` call changed, the calls of
 * subagents too. The client merges the calls into a turn's list. A file that a shell command changed is not
 * in it, because Codex does not say. The contract is Rexa's `docs/acp-adapter-forks.md`.
 */
const FILE_CHANGES_CAPABILITY = "sh.rexa/fileChanges";
/** The `session_info_update._meta` key that carries one {@link FileChangeCall}. */
const FILE_CHANGE_META = "sh.rexa/fileChange";
/** The `_meta` key of `session/prompt` and `_session/steering` that carries the client's own id for the prompt. */
const PROMPT_ID_META = "sh.rexa/promptId";

export type FileChange = {
    path: string;
    change: "created" | "modified" | "deleted" | "renamed";
    /** Where a renamed file came from. */
    previousPath?: string;
    additions: number;
    deletions: number;
};

export type FileChangeCall = {
    /** The client's id for the prompt whose turn made the call. */
    promptId?: string;
    /** Codex's id for that turn, which its stored history keeps. */
    turnId: string;
    callId: string;
    /** Absent for the main agent. */
    agent?: {id: string};
    /** `apply_patch` writes its own files. */
    tool: "edit";
    startedAt: number;
    endedAt: number;
    files: FileChange[];
};

type Turn = {turnId: string, promptId: string | undefined};

export function clientTakesFileChanges(capabilities: ClientCapabilities | null | undefined): boolean {
    const declared = capabilities?._meta?.[FILE_CHANGES_CAPABILITY];
    return declared !== undefined && declared !== null && declared !== false;
}

export function requestedPromptId(meta: Record<string, unknown> | null | undefined): string | undefined {
    const id = meta?.[PROMPT_ID_META];
    return typeof id === "string" && id.length > 0 ? id : undefined;
}

export function fileChangeMeta(call: FileChangeCall): Record<string, unknown> {
    return {[FILE_CHANGE_META]: call};
}

/** Reads the files of a session's `apply_patch` calls, and the turn that each belongs to. */
export class ToolFileChanges {
    private promptId: string | undefined;
    private readonly startedAt = new Map<string, number>();
    /** The root turn that started each subagent turn, which can outlive it. */
    private readonly rootTurns = new Map<string, Turn>();

    constructor(private readonly threadId: string, private readonly cwd: string) {}

    /** The root thread works on this prompt from here on. */
    promptStarted(promptId: string | undefined): void {
        this.promptId = promptId;
    }

    /** The call that `notification` completes, if it changed files. */
    observe(notification: ServerNotification, rootTurnId: string | null): FileChangeCall | null {
        switch (notification.method) {
            case "turn/started":
                this.rootTurnOf(notification.params.threadId, notification.params.turn.id, rootTurnId);
                return null;
            case "item/started":
                if (notification.params.item.type === "fileChange") {
                    this.startedAt.set(notification.params.item.id, notification.params.startedAtMs);
                }
                return null;
            case "item/completed":
                break;
            default:
                return null;
        }
        const {item, threadId, turnId, completedAtMs} = notification.params;
        if (item.type !== "fileChange") return null;
        const startedAt = this.startedAt.get(item.id) ?? completedAtMs;
        this.startedAt.delete(item.id);
        const turn = this.rootTurnOf(threadId, turnId, rootTurnId);
        if (item.status !== "completed" || item.changes.length === 0 || turn === null) return null;
        return {
            ...(turn.promptId === undefined ? {} : {promptId: turn.promptId}),
            turnId: turn.turnId,
            callId: item.id,
            ...(threadId === this.threadId ? {} : {agent: {id: threadId}}),
            tool: "edit",
            startedAt,
            endedAt: completedAtMs,
            files: item.changes.map(change => this.fileOf(change)),
        };
    }

    private rootTurnOf(threadId: string, turnId: string, rootTurnId: string | null): Turn | null {
        if (threadId === this.threadId) return {turnId, promptId: this.promptId};
        const key = `${threadId}\n${turnId}`;
        const known = this.rootTurns.get(key);
        if (known !== undefined) return known;
        if (rootTurnId === null) return null;
        const turn = {turnId: rootTurnId, promptId: this.promptId};
        this.rootTurns.set(key, turn);
        return turn;
    }

    private fileOf(change: FileUpdateChange): FileChange {
        const file = path.resolve(this.cwd, change.path);
        switch (change.kind.type) {
            case "add":
                return {path: file, change: "created", additions: lineCount(change.diff), deletions: 0};
            case "delete":
                return {path: file, change: "deleted", additions: 0, deletions: lineCount(change.diff)};
            case "update": {
                const counts = hunkCounts(change.diff);
                if (change.kind.move_path === null) return {path: file, change: "modified", ...counts};
                const moved = path.resolve(this.cwd, change.kind.move_path);
                return {path: moved, change: "renamed", previousPath: file, ...counts};
            }
        }
    }
}

/** Codex sends the whole text of an added or a deleted file. */
function lineCount(text: string): number {
    return text === "" ? 0 : text.replace(/\n$/, "").split("\n").length;
}

/** An update comes as hunks. File headers can stand before them. */
function hunkCounts(diff: string): Pick<FileChange, "additions" | "deletions"> {
    const start = diff.search(/^@@ /m);
    const lines = start < 0 ? [] : diff.slice(start).split("\n");
    return {
        additions: lines.filter(line => line.startsWith("+")).length,
        deletions: lines.filter(line => line.startsWith("-")).length,
    };
}
