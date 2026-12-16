import { useEffect, useMemo, useState } from "react";
import type { ThemedToken } from "shiki/core";
import { cachedTokens, canHighlight, highlightTokens } from "@/lib/highlight";
import type { Language } from "@/lib/language";

/**
 * How often a growing text (a code block an agent is still writing, typing at the end of a message) is
 * highlighted again. Each run tokenises the whole text, and a stream appends about 30 times a second.
 */
export const GROWING_HIGHLIGHT_MS = 300;

type Got = { code: string; lang: Language; tokens: ThemedToken[][]; at: number };

/**
 * `tokens` (made for `before`) stretched over `code`, which continues it: the lines before the last one
 * keep their colours, the rest is plain until the next run.
 */
function extend(tokens: ThemedToken[][], code: string): ThemedToken[][] {
  const kept = tokens.slice(0, -1);
  const rest = code
    .split("\n")
    .slice(kept.length)
    .map((content): ThemedToken[] => [{ content, offset: 0 }]);
  return [...kept, ...rest];
}

/**
 * The tokens for `code` in `lang`, null while they are loading, when too big, or when it can't be done.
 * While the text only grows, the last tokens are kept for the lines they cover and the next run waits
 * for `GROWING_HIGHLIGHT_MS`; those in-between texts aren't cached.
 */
export function useTokens(code: string, lang: Language | null): ThemedToken[][] | null {
  const hit = lang ? cachedTokens(code, lang) : undefined;
  const [got, setGot] = useState<Got | null>(null);
  const same = !!got && got.lang === lang && got.code === code;
  const growing = !!got && got.lang === lang && !same && code.startsWith(got.code);
  useEffect(() => {
    if (!lang || hit || same || !canHighlight(code)) return;
    let current = true;
    const run = () =>
      void highlightTokens(code, lang, () => current, { cache: !growing }).then((tokens) => {
        if (current && tokens) setGot({ code, lang, tokens, at: performance.now() });
      });
    const wait = growing && got ? Math.max(0, got.at + GROWING_HIGHLIGHT_MS - performance.now()) : 0;
    const timer = wait > 0 ? setTimeout(run, wait) : (run(), undefined);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [code, lang, hit, same, growing, got]);
  // The same array for the same text, so callers can compare it (markdown-textarea keeps the last one).
  const stretched = useMemo(() => (growing && got ? extend(got.tokens, code) : null), [growing, got, code]);
  if (hit) return hit;
  if (same) return got.tokens;
  return stretched;
}
