import type { ExtensionSettings, SpeechLang } from './types';

export interface SpeechPlaybackResult {
  ok: boolean;
  usedLang: SpeechLang;
  usedVoiceName?: string;
  warning?: string;
}

export interface SpeechOptions {
  win?: Window;
  onErrorWarning?: (message: string) => void;
}

export type SpeechSettings = Pick<
  ExtensionSettings,
  'speechLang' | 'speechVoiceURI' | 'speechRate' | 'uiLocale'
>;

function normalizeLangTag(lang: string): string {
  return lang.trim().toLowerCase().replace(/_/g, '-');
}

function matchesTargetLocale(voiceLang: string, targetLang: SpeechLang): boolean {
  const norm = normalizeLangTag(voiceLang);
  if (targetLang === 'zh-TW') {
    return norm === 'zh-tw' || norm === 'zh-hant-tw' || norm === 'zh-hant';
  }
  return norm === 'zh-cn' || norm === 'zh-hans-cn' || norm === 'zh-hans';
}

function isAnyChineseVoice(voiceLang: string): boolean {
  const norm = normalizeLangTag(voiceLang);
  return norm === 'zh' || norm.startsWith('zh-');
}

function pickPreferredVoice(voices: SpeechSynthesisVoice[]): SpeechSynthesisVoice | undefined {
  return voices.find((v) => v.default) ?? voices[0];
}

export function listChineseVoices(win?: Window): SpeechSynthesisVoice[] {
  const targetWin = win ?? (typeof window !== 'undefined' ? window : undefined);
  const synth = targetWin?.speechSynthesis;
  if (!synth || typeof synth.getVoices !== 'function') return [];
  return synth.getVoices().filter((voice) => isAnyChineseVoice(voice.lang));
}

export function speakChineseText(
  text: string,
  settings: SpeechSettings,
  options?: SpeechOptions
): SpeechPlaybackResult {
  const en = settings.uiLocale === 'en';
  const desiredLang: SpeechLang = settings.speechLang === 'zh-CN' ? 'zh-CN' : 'zh-TW';
  const trimmed = text.trim();
  if (!trimmed) {
    return {
      ok: false,
      usedLang: desiredLang,
      warning: en ? 'No text to pronounce.' : 'Không có nội dung để phát âm.'
    };
  }

  const targetWin = options?.win ?? (typeof window !== 'undefined' ? window : undefined);
  const synth = targetWin?.speechSynthesis;
  const UtteranceCtor =
    (targetWin as unknown as { SpeechSynthesisUtterance?: typeof SpeechSynthesisUtterance })
      ?.SpeechSynthesisUtterance ?? globalThis.SpeechSynthesisUtterance;

  if (!synth || typeof synth.speak !== 'function' || typeof UtteranceCtor !== 'function') {
    return {
      ok: false,
      usedLang: desiredLang,
      warning: en
        ? 'Speech playback is unavailable in this browser.'
        : 'Trình duyệt này không hỗ trợ phát âm.'
    };
  }

  const voices = typeof synth.getVoices === 'function' ? synth.getVoices() : [];
  const requestedVoiceId = (settings.speechVoiceURI ?? '').trim();
  let selectedVoice: SpeechSynthesisVoice | undefined;
  let warning: string | undefined;

  const localeMatches = voices.filter((v) => matchesTargetLocale(v.lang, desiredLang));
  const anyZhMatches = voices.filter((v) => isAnyChineseVoice(v.lang));

  if (requestedVoiceId) {
    selectedVoice = voices.find(
      (v) => v.voiceURI === requestedVoiceId || v.name === requestedVoiceId
    );
    if (!selectedVoice) {
      selectedVoice = pickPreferredVoice(localeMatches) ?? pickPreferredVoice(anyZhMatches);
      warning = en
        ? `Voice "${requestedVoiceId}" is unavailable; using fallback.`
        : `Giọng đọc "${requestedVoiceId}" không khả dụng; đang dùng giọng thay thế.`;
    }
  } else {
    selectedVoice = pickPreferredVoice(localeMatches);
    if (!selectedVoice) {
      selectedVoice = pickPreferredVoice(anyZhMatches);
      if (selectedVoice) {
        warning = en
          ? `Desired ${desiredLang} voice is unavailable; falling back to ${selectedVoice.lang}.`
          : `Không tìm thấy giọng đọc ${desiredLang}; đang dùng giọng thay thế (${selectedVoice.lang}).`;
      } else {
        warning = en
          ? `Desired ${desiredLang} voice is unavailable on this device.`
          : `Không tìm thấy giọng đọc ${desiredLang} trên thiết bị này.`;
      }
    }
  }

  const rawRate = settings.speechRate;
  const rate =
    typeof rawRate === 'number' && Number.isFinite(rawRate)
      ? Math.min(2, Math.max(0.5, rawRate))
      : 1.0;

  const utterance = new UtteranceCtor(trimmed);
  utterance.lang = selectedVoice?.lang || desiredLang;
  utterance.rate = rate;
  if (selectedVoice) {
    utterance.voice = selectedVoice;
  }

  utterance.onerror = (event: SpeechSynthesisErrorEvent) => {
    const errCode = (event as unknown as { error?: string })?.error;
    if (errCode === 'canceled' || errCode === 'interrupted') return;
    options?.onErrorWarning?.(
      en
        ? 'Could not play speech audio with the current voice.'
        : 'Không thể phát âm bằng giọng đọc hiện tại.'
    );
  };

  if (typeof synth.cancel === 'function') {
    synth.cancel();
  }
  synth.speak(utterance);

  return {
    ok: true,
    usedLang: desiredLang,
    ...(selectedVoice ? { usedVoiceName: selectedVoice.name } : {}),
    ...(warning ? { warning } : {})
  };
}

export function speakWithNotice(
  text: string,
  settings: SpeechSettings,
  onNotice: (message: string) => void
): SpeechPlaybackResult {
  onNotice('');
  const result = speakChineseText(text, settings, {
    onErrorWarning: (warning) => onNotice(warning)
  });
  if (result.warning) {
    onNotice(result.warning);
  }
  return result;
}
