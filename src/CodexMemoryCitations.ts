import type {MemoryCitation} from "./app-server/v2/MemoryCitation";

/** Format completed message provenance as Markdown understood by ACP clients. */
export function renderMemoryCitations(citation: MemoryCitation | null | undefined): string {
    const sources = (citation?.entries ?? []).flatMap(({path, lineStart, lineEnd, note}) => {
        const location = path.trim();
        if (!location || !Number.isSafeInteger(lineStart) || !Number.isSafeInteger(lineEnd)
            || lineStart < 1 || lineEnd < lineStart) return [];
        const label = escapeMarkdown(`${location}:${lineStart}-${lineEnd}`);
        const description = escapeMarkdown(note.trim());
        return [description ? `- ${label} — ${description}` : `- ${label}`];
    });
    return sources.length ? `\n\n<details>\n<summary>Read memory</summary>\n\n${sources.join("\n")}\n\n</details>` : "";
}

function escapeMarkdown(text: string): string {
    return text.replace(/\s+/g, " ").replace(/[!-\/:-@\[-`{-~]/g, "\\$&");
}
