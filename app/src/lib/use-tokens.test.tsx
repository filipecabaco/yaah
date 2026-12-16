// A text that grows (a code block an agent is still writing) keeps the colours it has while the next
// highlight waits, instead of falling back to plain text on every append.
import { renderHook, waitFor } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { cachedTokens } from "@/lib/highlight";
import { GROWING_HIGHLIGHT_MS, useTokens } from "@/lib/use-tokens";

const coloured = (line: { htmlStyle?: unknown }[] | undefined) => !!line?.some((t) => t.htmlStyle);

describe("useTokens on a growing text", () => {
  it("keeps the finished lines' colours, shows the new ones plain, and catches up after the pause", async () => {
    const first = "const a = 1;\nlet b";
    const { result, rerender } = renderHook(({ code }) => useTokens(code, "typescript"), { initialProps: { code: first } });
    await waitFor(() => expect(result.current).not.toBeNull());

    const grown = `${first} = 2;\nconst c = a + b;`;
    rerender({ code: grown });
    // Right away: no flash of plain text. Line 1 keeps its colours; the rest waits as plain text.
    const now = result.current!;
    expect(now.map((l) => l.map((t) => t.content).join(""))).toEqual(grown.split("\n"));
    expect(coloured(now[0])).toBe(true);
    expect(coloured(now[1]) || coloured(now[2])).toBe(false);

    // Then the whole text is highlighted, within the pause.
    await waitFor(() => expect(coloured(result.current?.[2])).toBe(true), { timeout: GROWING_HIGHLIGHT_MS + 1000 });
    // In-between versions of a growing text aren't cached: they'd push finished ones out.
    expect(cachedTokens(grown, "typescript")).toBeUndefined();
    expect(cachedTokens(first, "typescript")).toBeDefined();
  });
});
