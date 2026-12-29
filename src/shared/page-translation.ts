import type { UiLocale } from './types';

export const PAGE_TRANSLATION_MAX_CHARS = 5000;
export const PAGE_TRANSLATION_STUDY_MAX_CHARS = 300;
export const PAGE_TRANSLATION_CONTEXT_MAX_CHARS = 1500;

export type PageTranslationProvider = 'local_translator' | 'gemini' | 'google';

export interface PageTranslationVocabItem {
  word: string;
  pinyin: string;
  meaning: string;
}

export type LocalTranslatorAvailability =
  | 'available'
  | 'downloadable'
  | 'downloading'
  | 'unavailable'
  | 'unsupported';

export type PageTranslationErrorCode =
  | 'EMPTY_TEXT'
  | 'TEXT_TOO_LONG'
  | 'LOCAL_UNAVAILABLE'
  | 'LOCAL_DOWNLOADABLE'
  | 'LOCAL_DOWNLOADING'
  | 'CONSENT_REQUIRED'
  | 'OFFLINE'
  | 'MISSING_API_KEY'
  | 'AUTH_ERROR'
  | 'RATE_LIMITED'
  | 'QUOTA_EXCEEDED'
  | 'TIMEOUT'
  | 'CANCELLED'
  | 'REMOTE_ERROR'
  | 'UNKNOWN';

export type TextValidationResult =
  | { ok: true; text: string; charCount: number }
  | { ok: false; code: 'EMPTY_TEXT' | 'TEXT_TOO_LONG'; charCount: number; maxChars: number };

export interface PageTranslationSuccess {
  ok: true;
  requestId: string;
  sourceText: string;
  translatedText: string;
  vocab?: PageTranslationVocabItem[];
  nuance?: string;
  provider: PageTranslationProvider;
  providerLabel: string;
  sourceLanguage: string;
  targetLanguage: string;
  model?: string;
  fromCache?: boolean;
}

export interface PageTranslationFailure {
  ok: false;
  requestId: string;
  code: PageTranslationErrorCode;
  error: string;
  charCount?: number;
  maxChars?: number;
  availability?: LocalTranslatorAvailability;
  sourceLanguage?: string;
  targetLanguage?: string;
  canOfferRemoteFallback?: boolean;
  canDownloadLocal?: boolean;
  retryAfterMs?: number;
}

export type PageTranslationResult = PageTranslationSuccess | PageTranslationFailure;

export interface ChromeTranslatorDownloadProgressEvent {
  loaded: number;
  total?: number;
}

export interface ChromeTranslatorMonitor {
  addEventListener: (
    type: 'downloadprogress',
    listener: (event: ChromeTranslatorDownloadProgressEvent) => void
  ) => void;
}

export interface ChromeTranslatorInstance {
  translate: (text: string, options?: { signal?: AbortSignal }) => Promise<string>;
  destroy?: () => void;
}

export interface ChromeTranslatorApi {
  availability: (options: {
    sourceLanguage: string;
    targetLanguage: string;
  }) => Promise<string>;
  create: (options: {
    sourceLanguage: string;
    targetLanguage: string;
    signal?: AbortSignal;
    monitor?: (monitor: ChromeTranslatorMonitor) => void;
  }) => Promise<ChromeTranslatorInstance>;
}

export interface LocalAvailabilityProbe {
  availability: LocalTranslatorAvailability;
  sourceLanguage: string;
  targetLanguage: string;
}

export function countUnicodeCharacters(text: string): number {
  if (!text) return 0;
  return Array.from(text).length;
}

export function validatePageTranslationText(rawText: string): TextValidationResult {
  const text = (rawText || '').trim();
  const charCount = countUnicodeCharacters(text);
  if (charCount === 0) {
    return { ok: false, code: 'EMPTY_TEXT', charCount: 0, maxChars: PAGE_TRANSLATION_MAX_CHARS };
  }
  if (charCount > PAGE_TRANSLATION_MAX_CHARS) {
    return {
      ok: false,
      code: 'TEXT_TOO_LONG',
      charCount,
      maxChars: PAGE_TRANSLATION_MAX_CHARS
    };
  }
  return { ok: true, text, charCount };
}

export function getChromeTranslatorApi(scope: unknown = globalThis): ChromeTranslatorApi | undefined {
  const candidate = (scope as { Translator?: ChromeTranslatorApi } | null)?.Translator;
  if (
    candidate &&
    typeof candidate.availability === 'function' &&
    typeof candidate.create === 'function'
  ) {
    return candidate;
  }
  return undefined;
}

const SIMPLIFIED_ONLY_RE = /[这为发国体学经现来过对还进说时个会着没点开电长门车马东见关实业产测译简]/;
const TRADITIONAL_ONLY_RE = /[這為發國體學經現來過對還進說時個會著沒點開電長門車馬東見關實業產測譯繁簡]/;
const VIETNAMESE_DIACRITIC_RE = /[ăâđêôơưàáảãạằắẳẵặầấẩẫậèéẻẽẹềếểễệìíỉĩịòóỏõọồốổỗộờớởỡợùúủũụừứửữựỳýỷỹỵ]/i;

function expandBcp47Subtag(code: string): string[] {
  const base = code.split('-')[0];
  return base && base !== code ? [code, base] : [code];
}

/**
 * Resolves candidate BCP-47 source tags for Chrome's on-device Translator API
 * from an explicit language setting or script-based `auto` detection.
 */
export function resolveLocalSourceCandidates(
  text: string,
  preferredSourceLanguage?: string
): string[] {
  const pref = (preferredSourceLanguage || '').trim();
  if (!pref || pref === 'auto') {
    if (/[\u3040-\u30ff]/.test(text)) return ['ja'];
    if (/[\uac00-\ud7af\u1100-\u11ff]/.test(text)) return ['ko'];
    if (/[\u0e00-\u0e7f]/.test(text)) return ['th'];
    if (/[\u4e00-\u9fff\u3400-\u4dbf]/.test(text)) {
      if (SIMPLIFIED_ONLY_RE.test(text) && !TRADITIONAL_ONLY_RE.test(text)) {
        return ['zh', 'zh-Hans'];
      }
      return ['zh-Hant', 'zh'];
    }
    if (VIETNAMESE_DIACRITIC_RE.test(text)) return ['vi'];
    if (/[A-Za-z]/.test(text)) return ['en'];
    return ['zh-Hant', 'zh'];
  }
  if (pref === 'zh-CN' || pref === 'zh-Hans') {
    return ['zh', 'zh-Hans'];
  }
  if (pref === 'zh-TW' || pref === 'zh-Hant') {
    return ['zh-Hant', 'zh'];
  }
  if (pref === 'zh') {
    return ['zh', 'zh-Hant'];
  }
  return expandBcp47Subtag(pref);
}

/**
 * Resolves candidate BCP-47 target tags for Chrome's on-device Translator API.
 */
export function resolveLocalTargetCandidates(targetLanguage?: string): string[] {
  const target = (targetLanguage || '').trim();
  if (!target) return ['en'];
  if (target === 'zh-TW' || target === 'zh-Hant') {
    return ['zh-Hant', 'zh'];
  }
  if (target === 'zh-CN' || target === 'zh-Hans') {
    return ['zh-Hans', 'zh'];
  }
  if (target === 'zh') {
    return ['zh', 'zh-Hant'];
  }
  return expandBcp47Subtag(target);
}

export function detectChineseSourceCandidates(
  text: string,
  preferredSourceLanguage?: string
): string[] {
  return resolveLocalSourceCandidates(text, preferredSourceLanguage);
}

function normalizeAvailabilityStatus(raw: unknown): LocalTranslatorAvailability {
  switch (String(raw || '').toLowerCase()) {
    case 'available':
    case 'readily':
      return 'available';
    case 'downloadable':
    case 'after-download':
      return 'downloadable';
    case 'downloading':
      return 'downloading';
    case 'unavailable':
    case 'no':
      return 'unavailable';
    default:
      return 'unavailable';
  }
}

const AVAILABILITY_PRIORITY: Record<LocalTranslatorAvailability, number> = {
  available: 4,
  downloading: 3,
  downloadable: 2,
  unavailable: 1,
  unsupported: 0
};

export async function probeLocalTranslatorAvailability(
  api: ChromeTranslatorApi | undefined,
  sourceCandidates: string[] = ['zh-Hant', 'zh'],
  targetLanguage: string | string[] = 'en'
): Promise<LocalAvailabilityProbe> {
  const uniqueSources = Array.from(new Set(sourceCandidates.filter(Boolean)));
  const uniqueTargets = Array.from(
    new Set(
      (Array.isArray(targetLanguage)
        ? targetLanguage
        : resolveLocalTargetCandidates(targetLanguage)
      ).filter(Boolean)
    )
  );
  const fallbackSource = uniqueSources[0] || 'zh-Hant';
  const fallbackTarget = uniqueTargets[0] || 'en';
  if (!api || typeof api.availability !== 'function' || typeof api.create !== 'function') {
    return {
      availability: 'unsupported',
      sourceLanguage: fallbackSource,
      targetLanguage: fallbackTarget
    };
  }

  let best: LocalAvailabilityProbe = {
    availability: 'unavailable',
    sourceLanguage: fallbackSource,
    targetLanguage: fallbackTarget
  };

  for (const resolvedTarget of uniqueTargets) {
    for (const sourceLanguage of uniqueSources) {
      try {
        const raw = await api.availability({ sourceLanguage, targetLanguage: resolvedTarget });
        const status = normalizeAvailabilityStatus(raw);
        if (AVAILABILITY_PRIORITY[status] > AVAILABILITY_PRIORITY[best.availability]) {
          best = { availability: status, sourceLanguage, targetLanguage: resolvedTarget };
        }
        if (status === 'available') {
          return best;
        }
      } catch {
        // Ignore individual BCP-47 variant errors and keep checking remaining candidates.
      }
    }
  }

  return best;
}

export function formatPageTranslationProviderLabel(
  provider: PageTranslationProvider,
  locale: UiLocale = 'vi',
  model?: string
): string {
  const en = locale === 'en';
  if (provider === 'local_translator') {
    return en ? 'Local Translator (On-device)' : 'Local Translator (Trên thiết bị)';
  }
  if (provider === 'google') return 'Google Translate';
  if (typeof __DEV_BUILD__ === 'boolean' && !__DEV_BUILD__) {
    return locale === 'zh-TW' ||
      (locale === 'en' && typeof navigator !== 'undefined' &&
        /^zh-(TW|HK|MO|Hant)(-|$)/i.test(navigator.language))
      ? 'Gemini 翻譯'
      : 'Gemini Translate';
  }
  const suffix = model ? ` · ${model}` : '';
  return `Gemini${suffix}`;
}

export function formatPageTranslationError(
  code: PageTranslationErrorCode,
  locale: UiLocale = 'vi',
  meta?: { charCount?: number; maxChars?: number; retryAfterMs?: number; detail?: string }
): string {
  const en = locale === 'en';
  if (typeof __DEV_BUILD__ === 'boolean' && !__DEV_BUILD__) {
    switch (code) {
      case 'LOCAL_UNAVAILABLE':
        return en ? 'This device cannot translate this language pair. Try another pair.'
          : 'Thiết bị chưa hỗ trợ cặp ngôn ngữ này. Hãy thử cặp khác.';
      case 'AUTH_ERROR':
      case 'MISSING_API_KEY':
      case 'REMOTE_ERROR':
        return en ? 'Online translation is unavailable. Try again later or use on-device translation.'
          : 'Chưa thể dịch trực tuyến. Hãy thử lại sau hoặc dịch trên thiết bị.';
      case 'RATE_LIMITED':
      case 'QUOTA_EXCEEDED':
        return en ? 'The service is busy. Try again later or translate on this device.'
          : 'Dịch vụ đang bận. Hãy thử lại sau hoặc dịch trên thiết bị.';
    }
  }
  switch (code) {
    case 'EMPTY_TEXT':
      return en ? 'Enter or select text to translate.' : 'Hãy nhập hoặc chọn đoạn văn cần dịch.';
    case 'TEXT_TOO_LONG': {
      const count = meta?.charCount ?? 0;
      const max = meta?.maxChars ?? PAGE_TRANSLATION_MAX_CHARS;
      return en
        ? `Text exceeds the ${max.toLocaleString('en-US')} Unicode character limit (${count.toLocaleString('en-US')} characters). Shorten the text instead of truncating it.`
        : `Đoạn văn vượt quá giới hạn ${max.toLocaleString('vi-VN')} ký tự Unicode (${count.toLocaleString('vi-VN')} ký tự). Vui lòng rút gọn đoạn văn.`;
    }
    case 'LOCAL_DOWNLOADABLE':
      return en
        ? 'The on-device language pack needs to be downloaded via a button click in the Side Panel, or you can choose Gemini Translate.'
        : 'Gói ngôn ngữ trên thiết bị cần được tải xuống bằng thao tác bấm nút trong Side Panel, hoặc bạn có thể chọn Gemini Translate.';
    case 'LOCAL_DOWNLOADING':
      return en
        ? 'The on-device language pack is currently downloading. Please wait a moment and retry.'
        : 'Gói ngôn ngữ trên thiết bị đang được tải xuống. Vui lòng đợi một lát rồi thử lại.';
    case 'LOCAL_UNAVAILABLE':
      return en
        ? 'On-device Local Translator is unavailable on this browser/device. You can explicitly enable Gemini Translate.'
        : 'Trình dịch trên thiết bị (Local Translator) không khả dụng trên trình duyệt/thiết bị này. Bạn có thể chọn Gemini Translate.';
    case 'CONSENT_REQUIRED':
      return en
        ? 'Remote transmission requires your permission before sending text to Gemini Translate.'
        : 'Cần sự cho phép của bạn trước khi gửi văn bản lên Gemini Translate.';
    case 'OFFLINE':
      return en
        ? 'You appear to be offline. Reconnect or select Local Only.'
        : 'Thiết bị đang ngoại tuyến. Hãy kết nối lại hoặc chọn chỉ dịch trên thiết bị.';
    case 'MISSING_API_KEY':
      return en
        ? 'No Gemini API Key configured. Add your key in Live Captions → Settings before using Remote Fallback.'
        : 'Chưa cấu hình Gemini API Key. Hãy nhập API Key trong tab Phụ đề trực tiếp → Cài đặt trước khi dùng Gemini.';
    case 'AUTH_ERROR':
      return en
        ? 'Gemini API rejected the API key (401/403). Verify your key and permissions in Settings.'
        : 'Gemini từ chối API Key (401/403). Vui lòng kiểm tra lại API Key trong Cài đặt.';
    case 'RATE_LIMITED': {
      const waitSec = meta?.retryAfterMs ? Math.ceil(meta.retryAfterMs / 1000) : 0;
      return en
        ? `Gemini rate limit reached (429).${waitSec > 0 ? ` Try again in ~${waitSec}s.` : ' Please wait and retry manually.'}`
        : `Gemini đang giới hạn tốc độ (429).${waitSec > 0 ? ` Vui lòng thử lại sau ~${waitSec} giây.` : ' Vui lòng đợi rồi thử lại thủ công.'}`;
    }
    case 'QUOTA_EXCEEDED':
      return en
        ? 'Gemini API quota exceeded. Check your Google AI Studio billing/quota or retry later.'
        : 'Đã hết hạn mức (quota) Gemini API. Vui lòng kiểm tra tài khoản Google AI Studio hoặc thử lại sau.';
    case 'TIMEOUT':
      return en
        ? 'Translation request timed out. You can retry manually.'
        : 'Yêu cầu dịch bị quá thời gian chờ. Bạn có thể bấm Thử lại.';
    case 'CANCELLED':
      return en ? 'Translation cancelled.' : 'Đã huỷ yêu cầu dịch.';
    case 'REMOTE_ERROR':
      return meta?.detail
        ? (en ? `Gemini translation error: ${meta.detail}` : `Lỗi dịch Gemini: ${meta.detail}`)
        : (en ? 'Gemini translation failed. Please retry.' : 'Dịch qua Gemini thất bại. Vui lòng thử lại.');
    default:
      return meta?.detail || (en ? 'Translation failed.' : 'Không thể dịch văn bản lúc này.');
  }
}

export interface LocalTranslateOptions {
  requestId: string;
  text: string;
  sourceCandidates?: string[];
  targetLanguage?: string;
  allowDownload?: boolean;
  locale?: UiLocale;
  signal?: AbortSignal;
  onDownloadProgress?: (loaded: number, total?: number) => void;
}

export async function translateWithLocalTranslator(
  api: ChromeTranslatorApi | undefined,
  opts: LocalTranslateOptions
): Promise<PageTranslationResult> {
  const validation = validatePageTranslationText(opts.text);
  const locale = opts.locale ?? 'vi';
  if (!validation.ok) {
    return {
      ok: false,
      requestId: opts.requestId,
      code: validation.code,
      error: formatPageTranslationError(validation.code, locale, {
        charCount: validation.charCount,
        maxChars: validation.maxChars
      }),
      charCount: validation.charCount,
      maxChars: validation.maxChars
    };
  }

  if (opts.signal?.aborted) {
    return {
      ok: false,
      requestId: opts.requestId,
      code: 'CANCELLED',
      error: formatPageTranslationError('CANCELLED', locale)
    };
  }

  const requestedTarget = opts.targetLanguage || 'en';
  const candidates = opts.sourceCandidates ?? resolveLocalSourceCandidates(validation.text);
  const probe = await probeLocalTranslatorAvailability(api, candidates, requestedTarget);
  const targetLanguage = probe.targetLanguage;

  if (opts.signal?.aborted) {
    return {
      ok: false,
      requestId: opts.requestId,
      code: 'CANCELLED',
      error: formatPageTranslationError('CANCELLED', locale)
    };
  }

  if (probe.availability === 'unsupported' || probe.availability === 'unavailable') {
    return {
      ok: false,
      requestId: opts.requestId,
      code: 'LOCAL_UNAVAILABLE',
      error: formatPageTranslationError('LOCAL_UNAVAILABLE', locale),
      availability: probe.availability,
      sourceLanguage: probe.sourceLanguage,
      targetLanguage,
      canOfferRemoteFallback: true,
      canDownloadLocal: false
    };
  }

  if (probe.availability === 'downloadable' && !opts.allowDownload) {
    return {
      ok: false,
      requestId: opts.requestId,
      code: 'LOCAL_DOWNLOADABLE',
      error: formatPageTranslationError('LOCAL_DOWNLOADABLE', locale),
      availability: 'downloadable',
      sourceLanguage: probe.sourceLanguage,
      targetLanguage,
      canOfferRemoteFallback: true,
      canDownloadLocal: true
    };
  }

  if (probe.availability === 'downloading' && !opts.allowDownload) {
    return {
      ok: false,
      requestId: opts.requestId,
      code: 'LOCAL_DOWNLOADING',
      error: formatPageTranslationError('LOCAL_DOWNLOADING', locale),
      availability: 'downloading',
      sourceLanguage: probe.sourceLanguage,
      targetLanguage,
      canOfferRemoteFallback: true,
      canDownloadLocal: true
    };
  }

  let translator: ChromeTranslatorInstance | undefined;
  let onAbortCleanup: (() => void) | undefined;
  try {
    translator = await api!.create({
      sourceLanguage: probe.sourceLanguage,
      targetLanguage,
      ...(opts.signal ? { signal: opts.signal } : {}),
      monitor(monitor) {
        monitor.addEventListener('downloadprogress', (event) => {
          if (!opts.signal?.aborted) {
            opts.onDownloadProgress?.(event.loaded, event.total);
          }
        });
      }
    });

    if (opts.signal) {
      if (opts.signal.aborted) {
        translator.destroy?.();
        return {
          ok: false,
          requestId: opts.requestId,
          code: 'CANCELLED',
          error: formatPageTranslationError('CANCELLED', locale)
        };
      }
      onAbortCleanup = () => {
        try {
          translator?.destroy?.();
        } catch {
          // Ignore destroy errors during abort
        }
      };
      opts.signal.addEventListener('abort', onAbortCleanup, { once: true });
    }

    const translatedRaw = await translator.translate(validation.text, {
      ...(opts.signal ? { signal: opts.signal } : {})
    });
    if (opts.signal?.aborted) {
      return {
        ok: false,
        requestId: opts.requestId,
        code: 'CANCELLED',
        error: formatPageTranslationError('CANCELLED', locale)
      };
    }

    const translatedText = (translatedRaw || '').trim();
    if (!translatedText) {
      return {
        ok: false,
        requestId: opts.requestId,
        code: 'LOCAL_UNAVAILABLE',
        error: formatPageTranslationError('LOCAL_UNAVAILABLE', locale),
        availability: probe.availability,
        sourceLanguage: probe.sourceLanguage,
        targetLanguage,
        canOfferRemoteFallback: true
      };
    }

    return {
      ok: true,
      requestId: opts.requestId,
      sourceText: validation.text,
      translatedText,
      provider: 'local_translator',
      providerLabel: formatPageTranslationProviderLabel('local_translator', locale),
      sourceLanguage: probe.sourceLanguage,
      targetLanguage
    };
  } catch (err) {
    if (opts.signal?.aborted || (err instanceof Error && err.name === 'AbortError')) {
      return {
        ok: false,
        requestId: opts.requestId,
        code: 'CANCELLED',
        error: formatPageTranslationError('CANCELLED', locale)
      };
    }
    return {
      ok: false,
      requestId: opts.requestId,
      code: 'LOCAL_UNAVAILABLE',
      error: formatPageTranslationError('LOCAL_UNAVAILABLE', locale),
      availability: probe.availability,
      sourceLanguage: probe.sourceLanguage,
      targetLanguage,
      canOfferRemoteFallback: true
    };
  } finally {
    if (onAbortCleanup && opts.signal) {
      opts.signal.removeEventListener('abort', onAbortCleanup);
    }
    try {
      translator?.destroy?.();
    } catch {
      // Ignore cleanup errors
    }
  }
}

export function watchTranslationProgress(requestId: string, update: (provider: string) => void): () => void {
  const messages = globalThis.chrome?.runtime?.onMessage;
  const listener = (msg: import('./types').RuntimeMessage) => {
    if (msg.type === 'PAGE_TRANSLATION_PROGRESS' && msg.requestId === requestId) update(msg.provider);
  };
  messages?.addListener?.(listener);
  return () => messages?.removeListener?.(listener);
}

export interface PageTranslationStreamUpdate {
  translatedText: string;
  vocab?: PageTranslationVocabItem[];
  nuance?: string;
  providerLabel: string;
}

export function watchTranslationStream(
  requestId: string,
  onUpdate: (chunk: PageTranslationStreamUpdate) => void
): () => void {
  const messages = globalThis.chrome?.runtime?.onMessage;
  const listener = (msg: import('./types').RuntimeMessage) => {
    if (msg.type === 'PAGE_TRANSLATION_STREAM' && msg.requestId === requestId) {
      onUpdate({
        translatedText: msg.translatedText,
        vocab: msg.vocab,
        nuance: msg.nuance,
        providerLabel: msg.providerLabel
      });
    }
  };
  messages?.addListener?.(listener);
  return () => messages?.removeListener?.(listener);
}

function stripMarkdownFences(text: string): string {
  return text
    .trim()
    .replace(/^```[\w-]*\s*\r?\n?/, '')
    .replace(/\r?\n?```\s*$/, '')
    .trim();
}

const SECTION_MARKER_RE = /^[ \t]*(?:[-*•][ \t]+|\d+[.)][ \t]+)?\[(TRANSLATION|VOCAB|NUANCE)\][ \t]*:?[ \t]*/gim;
const EMPTY_STUDY_VALUE_RE = /^(?:none|n\/a|không có|khong co|không|null|-|—|\(none\)|\(không có\))\.?$/i;
const VOCAB_PAREN_RE = /^(.+?)\s*[（(]([^()（）]+)[)）]\s*[:：]\s*(.+)$/;
const VOCAB_DASH_RE = /^(.+?)\s+[-–—]\s+(.+?)\s+[-–—]\s+(.+)$/;
const VOCAB_PLAIN_RE = /^([^:：]+?)\s*[:：]\s*(.+)$/;

/**
 * Strips a trailing incomplete section marker (e.g. `[VOC` or `[NUAN`) while SSE chunks stream in.
 */
function stripTrailingPartialMarker(text: string): string {
  return text.replace(/(?:^|\r?\n)[ \t]*(?:[-*•][ \t]+|\d+[.)][ \t]+)?\[[a-z]{0,11}$/i, (match, offset: number) => {
    const bracketIdx = match.indexOf('[');
    const tail = match.slice(bracketIdx + 1).toUpperCase();
    if (!tail) return offset === 0 ? match : '';
    const isPrefix =
      'TRANSLATION]'.startsWith(tail) || 'VOCAB]'.startsWith(tail) || 'NUANCE]'.startsWith(tail);
    return isPrefix ? '' : match;
  });
}

function parseVocabLines(sectionText: string): PageTranslationVocabItem[] {
  const items: PageTranslationVocabItem[] = [];
  for (const rawLine of sectionText.split(/\r?\n/)) {
    if (items.length >= 3) break;
    const cleaned = rawLine
      .trim()
      .replace(/^(?:[-*•]\s+|\d+[.)]\s+)/, '')
      .trim();
    if (!cleaned || EMPTY_STUDY_VALUE_RE.test(cleaned)) continue;

    const withReading = cleaned.match(VOCAB_PAREN_RE) || cleaned.match(VOCAB_DASH_RE);
    if (withReading) {
      const word = withReading[1].trim();
      const pinyin = withReading[2].trim();
      const meaning = withReading[3].trim();
      if (word && pinyin && meaning) {
        items.push({ word, pinyin, meaning });
      }
      continue;
    }

    const plain = cleaned.match(VOCAB_PLAIN_RE);
    if (!plain) continue;
    const word = plain[1].trim();
    const meaning = plain[2].trim();
    if (word && meaning) {
      items.push({ word, pinyin: '', meaning });
    }
  }
  return items;
}

export function parseStructuredAiPageTranslation(rawText: string): {
  translatedText: string;
  vocab: PageTranslationVocabItem[];
  nuance?: string;
} {
  const unfenced = stripMarkdownFences(rawText || '');
  if (!unfenced) {
    return { translatedText: '', vocab: [], nuance: undefined };
  }

  SECTION_MARKER_RE.lastIndex = 0;
  const markers: Array<{ key: 'TRANSLATION' | 'VOCAB' | 'NUANCE'; start: number; contentStart: number }> = [];
  let match: RegExpExecArray | null;
  while ((match = SECTION_MARKER_RE.exec(unfenced)) !== null) {
    markers.push({
      key: match[1].toUpperCase() as 'TRANSLATION' | 'VOCAB' | 'NUANCE',
      start: match.index,
      contentStart: match.index + match[0].length
    });
  }

  const hasTranslationMarker = markers.some((m) => m.key === 'TRANSLATION');
  if (!hasTranslationMarker) {
    return {
      translatedText: unfenced,
      vocab: [],
      nuance: undefined
    };
  }

  const sections: Partial<Record<'TRANSLATION' | 'VOCAB' | 'NUANCE', string>> = {};
  for (let i = 0; i < markers.length; i++) {
    const cur = markers[i];
    const end = i + 1 < markers.length ? markers[i + 1].start : unfenced.length;
    const chunk = unfenced.slice(cur.contentStart, end);
    sections[cur.key] = sections[cur.key] ? `${sections[cur.key]}\n${chunk}` : chunk;
  }

  const rawTranslation = stripTrailingPartialMarker(sections.TRANSLATION || '');
  const translatedText = stripMarkdownFences(rawTranslation);
  const vocab = sections.VOCAB ? parseVocabLines(sections.VOCAB) : [];

  const rawNuance = sections.NUANCE ? stripMarkdownFences(sections.NUANCE) : '';
  const nuance = rawNuance && !EMPTY_STUDY_VALUE_RE.test(rawNuance) ? rawNuance : undefined;

  return {
    translatedText,
    vocab,
    nuance
  };
}

/**
 * Deterministic 32-bit FNV-1a hex hash of trimmed, whitespace-normalized context text.
 */
export function hashPageTranslationContext(context: string): string {
  const normalized = (context || '').trim().replace(/\s+/g, ' ');
  if (!normalized) return '';
  const bytes = new TextEncoder().encode(normalized);
  let hash = 0x811c9dc5;
  for (const byte of bytes) {
    hash ^= byte;
    hash = Math.imul(hash, 0x01000193);
  }
  return (hash >>> 0).toString(16).padStart(8, '0');
}
