// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_SETTINGS } from '../src/shared/types';
import { speakChineseText } from '../src/shared/speech';

function stubSpeech(voices: Array<{ name: string; lang: string; voiceURI: string; localService?: boolean; default?: boolean }>) {
  const spoken: Array<{ text: string; lang: string; rate: number; voice: unknown }> = [];
  const cancel = vi.fn();
  const speak = vi.fn((utterance: { text: string; lang: string; rate: number; voice: unknown }) => {
    spoken.push({
      text: utterance.text,
      lang: utterance.lang,
      rate: utterance.rate,
      voice: utterance.voice
    });
  });

  class MockUtterance {
    text: string;
    lang = '';
    rate = 1;
    voice: unknown = null;
    onerror: ((ev: { error?: string }) => void) | null = null;
    constructor(text: string) {
      this.text = text;
    }
  }

  vi.stubGlobal('SpeechSynthesisUtterance', MockUtterance);
  Object.defineProperty(window, 'speechSynthesis', {
    configurable: true,
    value: {
      getVoices: () => voices.map(v => ({ localService: true, ...v })),
      cancel,
      speak
    }
  });

  return { spoken, cancel, speak };
}

afterEach(() => {
  vi.unstubAllGlobals();
  Reflect.deleteProperty(window, 'speechSynthesis');
});

describe('speakChineseText', () => {
  it('defaults to zh-TW voice and cancels previous speech before speaking', () => {
    const twVoice = { localService: true, name: 'Meijia', lang: 'zh-TW', voiceURI: 'com.apple.voice.Meijia', default: true };
    const cnVoice = { name: 'Tingting', lang: 'zh-CN', voiceURI: 'com.apple.voice.Tingting' };
    const { spoken, cancel } = stubSpeech([cnVoice, twVoice]);

    const result = speakChineseText('潛力', DEFAULT_SETTINGS);

    expect(result).toEqual({
      ok: true,
      usedLang: 'zh-TW',
      usedVoiceName: 'Meijia'
    });
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(spoken).toEqual([
      {
        text: '潛力',
        lang: 'zh-TW',
        rate: 1,
        voice: twVoice
      }
    ]);
  });

  it('respects zh-CN, custom voice URI, and clamped playback rate settings', () => {
    const twVoice = { localService: true, name: 'Meijia', lang: 'zh-TW', voiceURI: 'voice-tw' };
    const cnVoice = { name: 'Tingting', lang: 'zh-CN', voiceURI: 'voice-cn' };
    const cnAlt = { name: 'Sinji', lang: 'zh-CN', voiceURI: 'voice-cn-alt' };
    const { spoken } = stubSpeech([twVoice, cnVoice, cnAlt]);

    const result = speakChineseText('潜力', {
      ...DEFAULT_SETTINGS,
      speechLang: 'zh-CN',
      speechVoiceURI: 'voice-cn-alt',
      speechRate: 0.75
    });

    expect(result).toEqual({
      ok: true,
      usedLang: 'zh-CN',
      usedVoiceName: 'Sinji'
    });
    expect(spoken[0]).toMatchObject({
      text: '潜力',
      lang: 'zh-CN',
      rate: 0.75,
      voice: cnAlt
    });
  });

  it('returns a clear non-blocking warning when the desired zh-TW voice is unavailable', () => {
    const enVoice = { name: 'Samantha', lang: 'en-US', voiceURI: 'voice-en' };
    const { spoken } = stubSpeech([enVoice, { name: 'Cloud', lang: 'zh-TW', voiceURI: 'cloud', localService: false }]);

    const result = speakChineseText('潛力', {
      ...DEFAULT_SETTINGS,
      uiLocale: 'en',
      speechLang: 'zh-TW'
    });

    expect(result.ok).toBe(false);
    expect(result.warning).toMatch(/zh-TW/i);
    expect(result.warning).toMatch(/unavailable/i);
    expect(spoken).toHaveLength(0);
  });

  it('warns gracefully when a configured voice URI is missing and falls back to matching locale voice', () => {
    const twVoice = { localService: true, name: 'Meijia', lang: 'zh-TW', voiceURI: 'voice-tw' };
    const { spoken } = stubSpeech([twVoice]);

    const result = speakChineseText('潛力', {
      ...DEFAULT_SETTINGS,
      uiLocale: 'vi',
      speechLang: 'zh-TW',
      speechVoiceURI: 'missing-voice'
    });

    expect(result.ok).toBe(true);
    expect(result.usedVoiceName).toBe('Meijia');
    expect(result.warning).toContain('missing-voice');
    expect(spoken[0].voice).toEqual(twVoice);
  });

  it('returns a non-blocking failure when speechSynthesis is unsupported', () => {
    const result = speakChineseText('潛力', { ...DEFAULT_SETTINGS, uiLocale: 'en' });
    expect(result.ok).toBe(false);
    expect(result.warning).toBeTruthy();
  });
});
