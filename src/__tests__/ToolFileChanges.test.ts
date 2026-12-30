import {describe, expect, it, vi} from "vitest";
import * as acp from "@agentclientprotocol/sdk/unstable";
import type {ServerNotification} from "../app-server";
import type {FileUpdateChange, PatchApplyStatus, Turn} from "../app-server/v2";
import {ToolFileChanges, type FileChange, type FileChangeCall} from "../ToolFileChanges";
import {createCodexMockTestFixture, createTestSessionState} from "./acp-test-utils";

const ROOT = "root-thread";

function patchItem(
    changes: FileUpdateChange[],
    {thread = ROOT, turn = "turn-1", id = "patch-1", status = "completed" as PatchApplyStatus} = {},
): ServerNotification[] {
    const item = {type: "fileChange" as const, id, changes, status};
    return [
        {method: "item/started", params: {threadId: thread, turnId: turn, startedAtMs: 100, item}},
        {method: "item/completed", params: {threadId: thread, turnId: turn, completedAtMs: 140, item}},
    ];
}

function created(path: string): FileUpdateChange {
    return {path, kind: {type: "add"}, diff: "x\ny\n"};
}

function turnOf(id: string, status: Turn["status"]): Turn {
    return {
        id,
        items: [],
        rootTurnId: null,
        itemsView: "notLoaded",
        status,
        error: null,
        startedAt: null,
        completedAt: null,
        durationMs: null,
    };
}

function observe(changes: ToolFileChanges, events: ServerNotification[], root: string | null = null): FileChangeCall[] {
    return events.flatMap(event => changes.observe(event, root) ?? []);
}

function filesOf(change: FileUpdateChange): FileChange[] | undefined {
    return observe(new ToolFileChanges(ROOT, "/repo"), patchItem([change]))[0]?.files;
}

describe("the files of an apply_patch call", () => {
    it("counts whole files, hunks and moves", () => {
        expect(filesOf(created("src/a.txt"))).toEqual([
            {path: "/repo/src/a.txt", change: "created", additions: 2, deletions: 0},
        ]);
        expect(filesOf({path: "/repo/b.txt", kind: {type: "delete"}, diff: "x\n"})).toEqual([
            {path: "/repo/b.txt", change: "deleted", additions: 0, deletions: 1},
        ]);
        const hunk = "@@ -1,2 +1,2 @@\n one\n-two\n+TWO";
        expect(filesOf({
            path: "c.txt",
            kind: {type: "update", move_path: null},
            diff: `--- a/c.txt\n+++ b/c.txt\n${hunk}\n`,
        })).toEqual([{path: "/repo/c.txt", change: "modified", additions: 1, deletions: 1}]);
        expect(filesOf({
            path: "c.txt",
            kind: {type: "update", move_path: "d.txt"},
            diff: `${hunk}\n\nMoved to: d.txt`,
        })).toEqual([
            {path: "/repo/d.txt", change: "renamed", previousPath: "/repo/c.txt", additions: 1, deletions: 1},
        ]);
    });

    it("says nothing for a patch that failed", () => {
        const changes = new ToolFileChanges(ROOT, "/repo");
        expect(observe(changes, patchItem([created("a.txt")], {status: "failed"}))).toEqual([]);
        expect(observe(changes, patchItem([], {}))).toEqual([]);
    });

    it("keeps a subagent on the turn and the prompt that started it", () => {
        const changes = new ToolFileChanges(ROOT, "/repo");
        const child = {thread: "child", turn: "child-turn", id: "patch-2"};
        changes.promptStarted("prompt-1");
        observe(changes, [
            {method: "turn/started", params: {threadId: "child", turn: turnOf("child-turn", "inProgress")}},
        ], "turn-1");
        changes.promptStarted("prompt-2");
        const calls = [
            ...observe(changes, patchItem([created("a.txt")], child), "turn-2"),
            ...observe(changes, patchItem([created("b.txt")], {turn: "turn-2"}), "turn-2"),
        ];
        expect(calls).toMatchObject([
            {promptId: "prompt-1", turnId: "turn-1", agent: {id: "child"}, startedAt: 100, endedAt: 140},
            {promptId: "prompt-2", turnId: "turn-2"},
        ]);
        expect(calls[1]).not.toHaveProperty("agent");
    });
});

describe("a prompt's file changes over ACP", () => {
    async function changesSentTo(clientCapabilities: acp.ClientCapabilities): Promise<unknown[]> {
        const fixture = createCodexMockTestFixture();
        const agent = fixture.getCodexAcpAgent();
        await agent.initialize({protocolVersion: acp.PROTOCOL_VERSION, clientCapabilities});
        const session = createTestSessionState({cwd: "/repo"});
        vi.spyOn(agent, "getSessionState").mockReturnValue(session);
        vi.spyOn(fixture.getCodexAppServerClient(), "turnStart")
            .mockResolvedValue({turn: turnOf("turn-1", "inProgress")});
        vi.spyOn(fixture.getCodexAppServerClient(), "awaitTurnCompleted").mockImplementationOnce(async () => {
            for (const event of patchItem([created("a.txt")], {thread: session.sessionId})) {
                fixture.sendServerNotification(event);
            }
            return {threadId: session.sessionId, turn: turnOf("turn-1", "completed")};
        });
        await agent.prompt({
            sessionId: session.sessionId,
            prompt: [{type: "text", text: "Write a file"}],
            _meta: {"sh.rexa/promptId": "prompt-1"},
        });
        return fixture.getAcpConnectionEvents([])
            .filter(event => event.method === "sessionUpdate")
            .flatMap(event => event.args[0].update._meta?.["sh.rexa/fileChange"] ?? []);
    }

    it("reach only a client that takes them", async () => {
        expect(await changesSentTo({_meta: {"sh.rexa/fileChanges": {}}})).toMatchObject([
            {promptId: "prompt-1", turnId: "turn-1", callId: "patch-1", files: [{path: "/repo/a.txt"}]},
        ]);
        expect(await changesSentTo({})).toEqual([]);
    });
});
