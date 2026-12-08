const MAX_CLIENT_CACHE = 2000;
const BATCH_LIMIT = 24;

export function glossItemKey(word: string, pinyin = ''): string {
  return `${word}|${pinyin.trim()}`;
}

/**
 * Formats a dictionary sense or machine-translated gloss into a compact 1–3 word label
 * suitable for inline display directly beneath a Chinese word.
 */
export function formatShortGloss(raw: string, maxChars = 12): string {
  const withoutNotes = raw
    .replace(/\([^)]*\)|\[[^\]]*\]|（[^）]*）|【[^】]*】/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!withoutNotes) return '';

  const firstClause = withoutNotes
    .split(/[;,/；，、·|]/)
    .map((part) => part.trim())
    .find(Boolean);
  if (!firstClause) return '';

  const cleaned = firstClause
    .replace(/^to\s+(?=\S)/i, '')
    .replace(/^[\s"'“”‘’.:!?-]+|[\s"'“”‘’.:!?-]+$/g, '')
    .trim();
  if (!cleaned) return '';

  const concise = cleaned.split(/\s+/).slice(0, 3).join(' ');
  if (concise.length <= maxChars) return concise;

  const limit = Math.max(2, maxChars - 1);
  const sliced = concise.slice(0, limit);
  const lastSpace = sliced.lastIndexOf(' ');
  const trimmed = lastSpace >= 5 ? sliced.slice(0, lastSpace) : sliced.trimEnd();
  return `${trimmed}…`;
}

interface PendingGlossRequest {
  cacheKey: string;
  key: string;
  word: string;
  pinyin: string;
  targetLang: string;
  callbacks: Set<(gloss: string) => void>;
}

export type GlossBatchFetcher = (
  words: Array<{ word: string; pinyin?: string }>,
  targetLang: string
) => Promise<Record<string, string>>;

/**
 * Batches and caches inline short-gloss lookups per microtask so rendering a caption
 * line issues at most one background IPC message for all unresolved words.
 */
export class InlineGlossClient {
  private readonly cache = new Map<string, string>();
  private readonly pending = new Map<string, PendingGlossRequest>();
  private flushScheduled = false;

  constructor(private readonly fetcher?: GlossBatchFetcher) {}

  getCached(word: string, pinyin: string, targetLang: string): string | undefined {
    return this.cache.get(`${targetLang}|${glossItemKey(word, pinyin)}`);
  }

  private setCached(cacheKey: string, value: string): void {
    this.cache.delete(cacheKey);
    this.cache.set(cacheKey, value);
    if (this.cache.size > MAX_CLIENT_CACHE) {
      const oldest = this.cache.keys().next().value;
      if (oldest !== undefined) this.cache.delete(oldest);
    }
  }

  request(
    word: string,
    pinyin: string,
    targetLang: string,
    onResolved: (gloss: string) => void
  ): void {
    const key = glossItemKey(word, pinyin);
    const cacheKey = `${targetLang}|${key}`;
    if (this.cache.has(cacheKey)) {
      const cached = this.cache.get(cacheKey)!;
      if (cached) onResolved(cached);
      return;
    }

    let entry = this.pending.get(cacheKey);
    if (!entry) {
      entry = {
        cacheKey,
        key,
        word,
        pinyin,
        targetLang,
        callbacks: new Set()
      };
      this.pending.set(cacheKey, entry);
    }
    entry.callbacks.add(onResolved);

    if (!this.flushScheduled) {
      this.flushScheduled = true;
      Promise.resolve().then(() => this.flush());
    }
  }

  private async flush(): Promise<void> {
    this.flushScheduled = false;
    if (this.pending.size === 0) return;
    const entries = [...this.pending.values()];
    this.pending.clear();

    const hasExtensionIpc =
      typeof chrome !== 'undefined' && typeof chrome.runtime?.sendMessage === 'function';
    if (!this.fetcher && !hasExtensionIpc) {
      return;
    }

    const byLang = new Map<string, PendingGlossRequest[]>();
    for (const entry of entries) {
      const list = byLang.get(entry.targetLang) ?? [];
      list.push(entry);
      byLang.set(entry.targetLang, list);
    }

    for (const [targetLang, langEntries] of byLang) {
      for (let i = 0; i < langEntries.length; i += BATCH_LIMIT) {
        const chunk = langEntries.slice(i, i + BATCH_LIMIT);
        const chunkWords = chunk.map(({ word, pinyin }) => ({ word, pinyin }));
        try {
          let glosses: Record<string, unknown> | undefined;
          if (this.fetcher) {
            glosses = await this.fetcher(chunkWords, targetLang);
          } else {
            const res = await chrome.runtime.sendMessage({
              type: 'LOOKUP_WORD_GLOSSES',
              words: chunkWords,
              targetLang
            });
            if (res?.ok && res.glosses && typeof res.glosses === 'object') {
              glosses = res.glosses as Record<string, unknown>;
            }
          }
          if (!glosses) continue;
          for (const item of chunk) {
            const rawGloss = glosses[item.key];
            const resolved = typeof rawGloss === 'string' ? rawGloss : '';
            this.setCached(item.cacheKey, resolved);
            if (resolved) {
              item.callbacks.forEach((cb) => cb(resolved));
            }
          }
        } catch {
          // Ignore transient IPC or network failures without caching empty results.
        }
      }
    }
  }
}
