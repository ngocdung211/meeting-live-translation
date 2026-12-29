import { describe, expect, it, vi } from 'vitest';
import {
  buildContentSettingsUpdate,
  isCaptionPage,
  isExtensionSender,
  isNotebookPage,
  isSidePanelSender
} from '../src/background/content-settings-guard';
import {
  createBackgroundMessageHandler,
  type BackgroundMessageRouterDeps
} from '../src/background/message-router';
import { DEFAULT_SETTINGS, type ExtensionSettings, type MeetingSession, type RuntimeMessage } from '../src/shared/types';

const EXT_BASE = 'chrome-extension://test-ext-id/';
const SIDEPANEL_URL = `${EXT_BASE}sidepanel.html`;

function makeSettings(overrides: Partial<ExtensionSettings> = {}): ExtensionSettings {
  return { ...DEFAULT_SETTINGS, ...overrides };
}

describe('content-settings-guard', () => {
  it('classifies caption, notebook, side panel, and extension sender URLs', () => {
    expect(isCaptionPage('https://meet.google.com/abc-defg-hij')).toBe(true);
    expect(isCaptionPage('https://teams.microsoft.com/v2/')).toBe(true);
    expect(isCaptionPage('https://app.zoom.us/wc/12345')).toBe(true);
    expect(isCaptionPage('https://www.youtube.com/watch?v=dQw4w9WgXcQ')).toBe(true);
    expect(isCaptionPage('https://example.com/article')).toBe(false);

    expect(isNotebookPage('https://notebooklm.google.com/notebook/123')).toBe(true);
    expect(isNotebookPage('https://notebook.google.com/notebook/123')).toBe(true);
    expect(isNotebookPage('https://notebooklm.google.com.evil.example/')).toBe(false);
    expect(isNotebookPage(undefined)).toBe(false);

    expect(isSidePanelSender(SIDEPANEL_URL, SIDEPANEL_URL)).toBe(true);
    expect(isSidePanelSender(`${SIDEPANEL_URL}?foo=1`, SIDEPANEL_URL)).toBe(false);
    expect(isSidePanelSender('https://meet.google.com/abc-defg-hij', SIDEPANEL_URL)).toBe(false);

    expect(isExtensionSender(`${EXT_BASE}options.html`, EXT_BASE)).toBe(true);
    expect(isExtensionSender(SIDEPANEL_URL, EXT_BASE)).toBe(true);
    expect(isExtensionSender('chrome-extension://other-id/sidepanel.html', EXT_BASE)).toBe(false);
    expect(isExtensionSender(undefined, EXT_BASE)).toBe(false);
  });

  it('allows card display booleans from any sender and strips privileged fields for untrusted pages', async () => {
    const loadSettings = vi.fn(async () => makeSettings());
    const update = await buildContentSettingsUpdate(
      {
        cardPinyin: false,
        cardHanViet: true,
        cardCharacters: false,
        showFloatingBox: false,
        overlayWidth: 500,
        exportIncludePinyin: true,
        geminiApiKey: 'stolen'
      },
      'https://example.com/page',
      loadSettings
    );

    expect(update).toEqual({
      cardPinyin: false,
      cardHanViet: true,
      cardCharacters: false
    });
    expect(loadSettings).not.toHaveBeenCalled();
  });

  it('filters caption overlay fields for Meet and routes showFloatingBox to youtube.enabled on YouTube', async () => {
    const loadSettings = vi.fn(async () =>
      makeSettings({ youtube: { enabled: true, fontScale: 1.2 } as ExtensionSettings['youtube'] })
    );

    const meetUpdate = await buildContentSettingsUpdate(
      {
        showFloatingBox: false,
        overlayWidth: 640,
        overlayLeft: null,
        overlayTop: Number.NaN,
        exportIncludeTranslation: false
      },
      'https://meet.google.com/abc-defg-hij',
      loadSettings
    );
    expect(meetUpdate).toEqual({
      showFloatingBox: false,
      overlayWidth: 640,
      overlayLeft: undefined
    });
    expect('overlayLeft' in (meetUpdate ?? {})).toBe(true);
    expect('overlayTop' in (meetUpdate ?? {})).toBe(false);
    expect(loadSettings).not.toHaveBeenCalled();

    const ytUpdate = await buildContentSettingsUpdate(
      { showFloatingBox: false },
      'https://www.youtube.com/watch?v=abc12345',
      loadSettings
    );
    expect(loadSettings).toHaveBeenCalledTimes(1);
    expect(ytUpdate).toEqual({
      youtube: { enabled: false, fontScale: 1.2 }
    });
  });

  it('filters NotebookLM export flags and validates savedNotebooks URLs', async () => {
    const loadSettings = vi.fn(async () => makeSettings());
    const update = await buildContentSettingsUpdate(
      {
        showFloatingBox: false,
        exportIncludeTranslation: true,
        exportIncludePinyin: false,
        savedNotebooks: [
          {
            id: 'ok',
            title: 'Valid',
            url: 'https://notebooklm.google.com/notebook/abc-123',
            extra: 'ignored'
          },
          { id: 'bad-url', title: 'Evil', url: 'https://evil.example/notebook/1' },
          null,
          { id: 123, title: 'BadId', url: 'https://notebooklm.google.com/notebook/xyz' }
        ]
      },
      'https://notebooklm.google.com/notebook/abc-123',
      loadSettings
    );

    expect(update).toEqual({
      exportIncludeTranslation: true,
      exportIncludePinyin: false,
      savedNotebooks: [
        {
          id: 'ok',
          title: 'Valid',
          url: 'https://notebooklm.google.com/notebook/abc-123'
        }
      ]
    });
  });

  it('returns null for empty or non-object patches', async () => {
    const loadSettings = vi.fn(async () => makeSettings());
    expect(await buildContentSettingsUpdate(null, 'https://example.com', loadSettings)).toBeNull();
    expect(await buildContentSettingsUpdate({}, 'https://meet.google.com/a', loadSettings)).toBeNull();
    expect(
      await buildContentSettingsUpdate({ showFloatingBox: 'yes' }, 'https://meet.google.com/a', loadSettings)
    ).toBeNull();
  });

  it('allows validated pageTranslationMode from content scripts while stripping consent and secret fields', async () => {
    const loadSettings = vi.fn(async () => makeSettings());
    for (const mode of ['ai_first', 'google_first', 'auto_local', 'local_only'] as const) {
      const update = await buildContentSettingsUpdate(
        {
          pageTranslationMode: mode,
          pageOnlineConsent: true,
          pageHostedConsent: true,
          captionOnlineConsent: true,
          pageConsentOrigin: 'https://evil.example',
          captionConsentOrigin: 'https://evil.example',
          hostedAiBaseUrl: 'https://evil.example',
          geminiApiKey: 'stolen',
          geminiKeys: [{ id: 'x', name: 'x', apiKey: 'stolen', enabled: true }],
          groqApiKey: 'stolen'
        },
        'https://example.com/article',
        loadSettings
      );
      expect(update).toEqual({ pageTranslationMode: mode });
    }

    expect(
      await buildContentSettingsUpdate(
        { pageTranslationMode: 'bogus_mode', pageOnlineConsent: true },
        'https://example.com/article',
        loadSettings
      )
    ).toBeNull();
    expect(loadSettings).not.toHaveBeenCalled();
  });
});

function createRouterHarness(overrides: Partial<ExtensionSettings> = {}) {
  let settings: ExtensionSettings = makeSettings({
    defaultNotebookUrl: 'https://notebooklm.google.com/notebook/default-1',
    ...overrides
  });
  const session: MeetingSession = {
    id: 'sess-1',
    meetingCode: 'abc-defg-hij',
    title: 'Daily Sync',
    startedAt: 1_700_000_000_000,
    updatedAt: 1_700_000_000_000,
    segments: [
      {
        id: 'seg-1',
        meetingCode: 'abc-defg-hij',
        speaker: 'Alice',
        sourceText: '你好世界',
        translatedText: 'Xin chào thế giới',
        isFinal: true,
        status: 'done',
        timestamp: 1_700_000_000_000
      }
    ]
  };

  const deps: BackgroundMessageRouterDeps = {
    getExtensionUrl: (path) => `${EXT_BASE}${path}`,
    liveSession: {
      upsertSegment: vi.fn(async () => {}),
      retryUntranslatedSegments: vi.fn(async () => {}),
      getSessionState: vi.fn(async () => ({ session, archive: [session] })),
      getArchive: vi.fn(async () => [session]),
      deleteArchivedSession: vi.fn(async () => []),
      renameSession: vi.fn(async (_id, title) => ({
        ok: true as const,
        session: { ...session, title },
        archive: [{ ...session, title }]
      })),
      clearSession: vi.fn(async () => ({ ...session, segments: [] })),
      generateSummary: vi.fn(async () => ({ summary: 'Summary', session })),
      ensureSession: vi.fn(async () => session),
      runStandaloneDemo: vi.fn(async () => {})
    },
    tabs: {
      queryMeetingTabs: vi.fn(async () => []),
      queryCaptionTabs: vi.fn(async () => [{ id: 7, url: 'https://meet.google.com/abc-defg-hij' } as chrome.tabs.Tab]),
      findPreferredCaptionTab: vi.fn(async () => ({ id: 7, url: 'https://meet.google.com/abc-defg-hij' } as chrome.tabs.Tab)),
      findActiveTab: vi.fn(async () => ({ id: 9, url: 'https://example.com/news' } as chrome.tabs.Tab)),
      sendMessage: vi.fn(async () => ({ ok: true, inRoom: true, captionDetected: true, meetingCode: 'abc-defg-hij' })) as BackgroundMessageRouterDeps['tabs']['sendMessage'],
      createTab: vi.fn(async () => ({}))
    },
    sidePanel: {
      openForTab: vi.fn(async () => {}),
      openWithPending: vi.fn(async () => {})
    },
    dictionary: {
      lookupCaptionDictionary: vi.fn(async () => undefined),
      localizeDictionaryEntry: vi.fn(async (entry) => entry),
      lookupCharacterEntry: vi.fn(async () => undefined),
      lookupDictionarySpan: vi.fn(async () => undefined),
      translateDictionarySenses: vi.fn(async () => []),
      lookupShortGlosses: vi.fn(async () => ({})),
      lookupDictionaryDetails: vi.fn(async () => ({
        query: '你',
        found: false,
        entries: [],
        related: []
      }) as never),
      annotateReadingTexts: vi.fn(async (texts) => texts.map(() => [])),
      lookupChineseWordMeaning: vi.fn(async () => ({ meaning: 'hello' }) as never),
      translateGoogleFast: vi.fn(async (text) => ({ translatedText: `vi:${text}`, engine: 'google_fast' as const }))
    },
    ai: {
      explainSegment: vi.fn(async () => 'Explanation'),
      testGeminiApiKey: vi.fn(async () => ({ ok: true, latencyMs: 12, usedModel: 'gemini-3.1-flash-lite' }))
    },
    storage: {
      getSettings: vi.fn(async () => structuredClone(settings)),
      saveSettings: vi.fn(async (patch) => {
        settings = { ...settings, ...patch };
      }),
      setSiteReadingMode: vi.fn(async (host, mode) => {
        settings = { ...settings, siteReadingModes: { ...settings.siteReadingModes, [host]: mode } };
        return structuredClone(settings);
      }),
      setSiteBlacklist: vi.fn(async (host, blacklisted) => {
        settings = { ...settings, siteBlacklist: blacklisted ? [host] : [] };
        return structuredClone(settings);
      }),
      getKnownWords: vi.fn(async () => ['你好']),
      setKnownWord: vi.fn(async (word, known) => (known ? ['你好', word] : [])),
      setPendingDictionaryDetails: vi.fn(async () => {}),
      getPendingNotebookLMPayload: vi.fn(async () => null),
      setPendingNotebookLMPayload: vi.fn(async () => {}),
      setNotebookExportStatus: vi.fn(async () => {}),
      setPendingSettingsFocus: vi.fn(async () => {})
    },
    siteEvents: {
      notifySiteStateUpdated: vi.fn(async () => {}),
      notifyVocabularyUpdated: vi.fn(async () => {}),
      notifyNotebookExportStatus: vi.fn(async () => {})
    },
    pageTranslation: {
      coordinate: vi.fn(async () => ({ ok: true, translatedText: 'Xin chào' } as never)),
      commitLocal: vi.fn(async () => ({ ok: true, cached: false } as never)),
      cancel: vi.fn(),
      checkLocalAvailability: vi.fn(async () => ({ available: 'readily', supported: true } as never)),
      openInSidePanel: vi.fn(async () => {}),
      getCacheStats: vi.fn(async () => ({ ok: true as const, count: 3 })),
      clearCache: vi.fn(async () => ({ ok: true as const })),
      forwardToSender: vi.fn()
    },
    vocabulary: {
      list: vi.fn(async () => []),
      search: vi.fn(async () => []),
      save: vi.fn(async (item) => ({ duplicate: false, item: { id: 'v1', dedupKey: 'k1', createdAt: 1, ...item } as never })),
      check: vi.fn(async () => ({ saved: false })),
      remove: vi.fn(async () => true),
      importItems: vi.fn(async (items) => ({ added: items as never, duplicateCount: 0 }))
    }
  };

  const handler = createBackgroundMessageHandler(deps);

  const send = (message: RuntimeMessage, sender: chrome.runtime.MessageSender = {}) =>
    new Promise<{ keepOpen: boolean; response: unknown }>((resolve) => {
      let resolved = false;
      const keepOpen = handler(message, sender, (response) => {
        resolved = true;
        resolve({ keepOpen: true, response });
      });
      if (!keepOpen && !resolved) {
        resolve({ keepOpen: false, response: undefined });
      }
    });

  return { deps, handler, send };
}

describe('createBackgroundMessageHandler', () => {
  it('ignores pass-through messages synchronously without responding', async () => {
    const h = createRouterHarness();
    const passThrough: RuntimeMessage[] = [
      { type: 'OFFSCREEN_TRANSLATE_PAGE', requestId: '1', text: 'a', sourceLanguage: 'zh', targetLanguage: 'vi' },
      { type: 'SIDEPANEL_TRANSLATE_PAGE', requestId: '2', text: 'a', sourceLanguage: 'zh', targetLanguage: 'vi' } as unknown as RuntimeMessage,
      { type: 'PAGE_TRANSLATION_PROGRESS', requestId: '3', provider: 'google' },
      { type: 'PAGE_TRANSLATION_STREAM', requestId: '4', translatedText: 'x', providerLabel: 'Gemini' },
      { type: 'SETTINGS_FOCUS_REQUESTED', section: 'ai' },
      { type: 'DICTIONARY_DETAILS_REQUESTED', details: { word: '你', createdAt: 1 } },
      { type: 'DICTIONARY_DETAILS_OPENED', word: '你' }
    ];

    for (const msg of passThrough) {
      const result = await h.send(msg);
      expect(result.keepOpen).toBe(false);
    }
  });

  it('dispatches live session and Meet tab messages cleanly', async () => {
    const h = createRouterHarness();

    const state = await h.send({ type: 'GET_SESSION_STATE', meetingCode: 'abc-defg-hij' });
    expect(state.response).toMatchObject({ ok: true, session: { id: 'sess-1' } });

    const meetStatus = await h.send({ type: 'GET_MEET_STATUS' });
    expect(meetStatus.response).toEqual({
      ok: true,
      hasMeetTab: true,
      inRoom: true,
      captionDetected: true,
      meetingCode: 'abc-defg-hij',
      platform: 'meet'
    });

    const reset = await h.send({ type: 'RESET_OVERLAY_POSITION' });
    expect(reset.response).toEqual({ ok: true });
    expect(h.deps.tabs.sendMessage).toHaveBeenCalledWith(7, { type: 'RESET_OVERLAY_POSITION' });
  });

  it('enforces sender origin guards for side panel, extension, caption, and notebook routes', async () => {
    const h = createRouterHarness({
      geminiKeys: [{ id: 'k1', label: 'Primary', apiKey: 'secret', enabled: true } as never]
    });

    // COMMIT_LOCAL_PAGE_TRANSLATION requires exact sidepanel.html URL.
    expect((await h.send(
      { type: 'COMMIT_LOCAL_PAGE_TRANSLATION', sourceText: '你好', translatedText: 'Xin chào', sourceLanguage: 'zh', targetLanguage: 'vi' },
      { url: 'https://example.com/' }
    )).response).toEqual({ ok: false });
    expect((await h.send(
      { type: 'COMMIT_LOCAL_PAGE_TRANSLATION', sourceText: '你好', translatedText: 'Xin chào', sourceLanguage: 'zh', targetLanguage: 'vi' },
      { url: SIDEPANEL_URL }
    )).response).toMatchObject({ ok: true });
    expect(h.deps.pageTranslation.commitLocal).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'COMMIT_LOCAL_PAGE_TRANSLATION', sourceText: '你好' }),
      expect.anything(),
      'example.com'
    );

    // TEST_GEMINI_KEY requires extension origin.
    expect((await h.send(
      { type: 'TEST_GEMINI_KEY', keyId: 'k1', model: 'gemini-3.1-flash-lite' },
      { url: 'https://evil.example/' }
    )).response).toEqual({ ok: false });
    expect((await h.send(
      { type: 'TEST_GEMINI_KEY', keyId: 'k1', model: 'gemini-3.1-flash-lite' },
      { url: SIDEPANEL_URL }
    )).response).toEqual({ ok: true, latencyMs: 12, usedModel: 'gemini-3.1-flash-lite' });

    // GET_CAPTION_SETTINGS requires caption page.
    expect((await h.send({ type: 'GET_CAPTION_SETTINGS' }, { url: 'https://example.com/' })).response).toEqual({
      ok: false
    });
    expect((await h.send({ type: 'GET_CAPTION_SETTINGS' }, { url: 'https://meet.google.com/abc-defg-hij' })).response).toMatchObject({
      ok: true
    });

    // GET_NOTEBOOK_STATE and CLEAR_NOTEBOOK_PAYLOAD require NotebookLM origin.
    expect((await h.send({ type: 'GET_NOTEBOOK_STATE' }, { url: 'https://example.com/' })).response).toEqual({
      ok: false
    });
    expect((await h.send({ type: 'CLEAR_NOTEBOOK_PAYLOAD' }, { url: 'https://notebooklm.google.com/notebook/1' })).response).toEqual({
      ok: true
    });
  });

  it('dispatches dictionary, site reading mode, page translation, vocabulary, and known words routes', async () => {
    const h = createRouterHarness();

    const modeRes = await h.send({ type: 'SET_SITE_READING_MODE', hostname: 'https://Example.com/path', mode: 'pinyin' });
    expect(modeRes.response).toEqual({
      ok: true,
      hostname: 'example.com',
      readingMode: 'pinyin',
      blacklisted: false
    });
    expect(h.deps.siteEvents.notifySiteStateUpdated).toHaveBeenCalledWith('example.com', 'pinyin', false);

    const knownBad = await h.send({ type: 'KNOWN_WORD_SET', word: '   ', known: true });
    expect(knownBad.response).toEqual({ ok: false });
    const knownOk = await h.send({ type: 'KNOWN_WORD_SET', word: '我們', known: true });
    expect(knownOk.response).toEqual({ ok: true, words: ['你好', '我们'] });

    const vocabSave = await h.send({
      type: 'VOCABULARY_SAVE',
      item: { word: '你好', traditional: '你好', simplified: '你好', pinyin: 'nǐ hǎo', meaning: 'xin chào', context: '' }
    } as RuntimeMessage);
    expect(vocabSave.response).toMatchObject({ ok: true, saved: true, duplicate: false });
    expect(h.deps.siteEvents.notifyVocabularyUpdated).toHaveBeenCalledTimes(1);

    const pageRes = await h.send(
      { type: 'TRANSLATE_PAGE_TEXT', requestId: 'r1', text: '你好', sourceLanguage: 'zh', targetLanguage: 'vi' } as RuntimeMessage,
      { tab: { id: 9, url: 'https://example.com/news' } as chrome.tabs.Tab }
    );
    expect(pageRes.response).toEqual({ ok: true, translatedText: 'Xin chào' });
    expect(h.deps.pageTranslation.coordinate).toHaveBeenCalledWith(
      expect.objectContaining({ requestId: 'r1' }),
      expect.any(Object),
      'example.com',
      expect.any(Function),
      false,
      expect.any(Function)
    );

    const hEnZh = createRouterHarness({ sourceLang: 'en', targetLang: 'zh-TW' });
    await hEnZh.send({ type: 'CHECK_LOCAL_TRANSLATOR' });
    expect(hEnZh.deps.pageTranslation.checkLocalAvailability).toHaveBeenCalledWith('en', 'zh-TW');
  });

  it('catches handler errors, rejects unknown messages, and prepares NotebookLM payloads', async () => {
    const h = createRouterHarness();

    const unknown = await h.send({ type: 'NO_SUCH_ROUTE' } as unknown as RuntimeMessage);
    expect(unknown.response).toEqual({ ok: false, error: 'Unknown message type' });

    const nblm = await h.send({ type: 'PREPARE_NOTEBOOKLM', meetingCode: 'abc-defg-hij' });
    expect(nblm.response).toMatchObject({ ok: true, fileName: expect.stringMatching(/^meet-abc-defg-hij-/) });
    expect(h.deps.storage.setPendingNotebookLMPayload).toHaveBeenCalledTimes(1);
    expect(h.deps.tabs.createTab).toHaveBeenCalledWith({
      url: 'https://notebooklm.google.com/notebook/default-1',
      active: true
    });

    vi.mocked(h.deps.liveSession.getArchive).mockRejectedValueOnce(new Error('boom'));
    const failed = await h.send({ type: 'GET_SESSION_ARCHIVE' });
    expect(failed.response).toEqual({ ok: false, error: 'boom' });
  });

  it('uses active targetLang and uiLocale across dictionary lookup and sense translation routes', async () => {
    const h = createRouterHarness();
    await h.deps.storage.saveSettings({ pageOnlineConsent: true, targetLang: 'ja', uiLocale: 'en' });

    vi.mocked(h.deps.dictionary.translateDictionarySenses).mockImplementationOnce(
      async (_word, _pinyin, translate) => [await translate('telephone')]
    );
    const senseRes = await h.send({
      type: 'TRANSLATE_DICTIONARY_SENSES',
      word: '電話',
      pinyin: 'diàn huà'
    });
    expect(senseRes.response).toEqual({ ok: true, senses: ['vi:telephone'] });
    expect(h.deps.dictionary.translateGoogleFast).toHaveBeenCalledWith(
      'telephone',
      'ja',
      false,
      'en',
      expect.any(AbortSignal)
    );

    vi.mocked(h.deps.dictionary.translateGoogleFast).mockClear();
    vi.mocked(h.deps.dictionary.translateDictionarySenses).mockImplementationOnce(
      async (_word, _pinyin, translate) => [await translate('bank')]
    );
    await h.send({
      type: 'TRANSLATE_DICTIONARY_SENSES',
      word: '銀行',
      pinyin: 'yín háng',
      targetLang: 'fr'
    });
    expect(h.deps.dictionary.translateGoogleFast).toHaveBeenCalledWith(
      'bank',
      'fr',
      false,
      'en',
      expect.any(AbortSignal)
    );

    // LOOKUP_DICTIONARY_DETAILS promotes offline English when targetLang starts with en without network calls
    await h.deps.storage.saveSettings({ targetLang: 'en', uiLocale: 'en' });
    const sampleEntry = {
      word: '銀行',
      traditional: '銀行',
      simplified: '银行',
      readings: [{ pinyin: 'yín háng', source: 'editorial' as const, senses: [{ meaning: 'ngân hàng' }], english: ['bank'] }]
    };
    vi.mocked(h.deps.dictionary.lookupDictionaryDetails).mockResolvedValueOnce({
      query: '銀行',
      entry: sampleEntry,
      characters: [],
      suggestions: []
    });
    vi.mocked(h.deps.dictionary.localizeDictionaryEntry).mockResolvedValueOnce({
      ...sampleEntry,
      readings: [{ pinyin: 'yín háng', source: 'cedict', senses: [{ meaning: 'bank' }] }]
    });
    vi.mocked(h.deps.dictionary.translateGoogleFast).mockClear();

    const detailsRes = await h.send({ type: 'LOOKUP_DICTIONARY_DETAILS', query: '銀行' });
    expect(h.deps.dictionary.lookupDictionaryDetails).not.toHaveBeenCalled();
    expect(detailsRes.response).toEqual({ ok: false });

    // LOOKUP_WORD offlineOnly promotes offline English when targetLang starts with en
    vi.mocked(h.deps.dictionary.lookupCaptionDictionary).mockResolvedValueOnce(sampleEntry);
    vi.mocked(h.deps.dictionary.localizeDictionaryEntry).mockClear();
    vi.mocked(h.deps.dictionary.localizeDictionaryEntry).mockResolvedValueOnce({
      ...sampleEntry,
      readings: [{ pinyin: 'yín háng', source: 'cedict', senses: [{ meaning: 'bank' }] }]
    });
    const offlineWord = await h.send({ type: 'LOOKUP_WORD', word: '銀行', offlineOnly: true });
    expect(h.deps.dictionary.lookupCaptionDictionary).toHaveBeenCalledWith('銀行', undefined, 'en');
    expect(h.deps.dictionary.localizeDictionaryEntry).toHaveBeenCalledWith(
      sampleEntry,
      'en',
      expect.any(Function)
    );
    expect(offlineWord.response).toMatchObject({
      ok: true,
      readings: [{ source: 'cedict', senses: [{ meaning: 'bank' }] }]
    });

    await h.send({ type: 'LOOKUP_SPAN', text: '銀行', anchorOffset: 0 });
    expect(h.deps.dictionary.lookupDictionarySpan).toHaveBeenCalledWith('銀行', 0, 'en');

    // LOOKUP_DICTIONARY_DETAILS machine-translates non-vi/non-en targetLang online
    await h.deps.storage.saveSettings({ targetLang: 'ja', uiLocale: 'en' });
    vi.mocked(h.deps.dictionary.lookupDictionaryDetails).mockResolvedValueOnce({
      query: '銀行',
      entry: sampleEntry,
      characters: [],
      suggestions: []
    });
    vi.mocked(h.deps.dictionary.localizeDictionaryEntry).mockClear();
    vi.mocked(h.deps.dictionary.translateGoogleFast).mockClear();
    vi.mocked(h.deps.dictionary.localizeDictionaryEntry).mockImplementationOnce(
      async (entry, _lang, translate) => ({
        ...entry,
        readings: [
          {
            pinyin: 'yín háng',
            source: 'machine' as const,
            senses: [{ meaning: await translate('bank', 'en') }],
            english: ['bank']
          }
        ]
      })
    );
    const jaDetails = await h.send({ type: 'LOOKUP_DICTIONARY_DETAILS', query: '銀行' });
    expect(h.deps.dictionary.translateGoogleFast).not.toHaveBeenCalled();
    expect(jaDetails.response).toEqual({ ok: false });

    // LOOKUP_WORD offlineOnly with non-vi/non-en stays strictly offline (zero remote calls)
    vi.mocked(h.deps.dictionary.lookupCaptionDictionary).mockResolvedValueOnce(sampleEntry);
    vi.mocked(h.deps.dictionary.localizeDictionaryEntry).mockClear();
    vi.mocked(h.deps.dictionary.translateGoogleFast).mockClear();
    vi.mocked(h.deps.dictionary.localizeDictionaryEntry).mockImplementationOnce(
      async (entry, _lang, translate) => {
        await expect(translate('bank', 'en')).rejects.toThrow('Offline lookup');
        return {
          ...entry,
          readings: [{ pinyin: 'yín háng', source: 'cedict' as const, senses: [{ meaning: 'bank' }] }]
        };
      }
    );
    await h.send({ type: 'LOOKUP_WORD', word: '銀行', offlineOnly: true });
    expect(h.deps.dictionary.translateGoogleFast).not.toHaveBeenCalled();

    // LOOKUP_DICTIONARY_DETAILS with targetLang=vi remains strictly offline
    await h.deps.storage.saveSettings({ targetLang: 'vi', uiLocale: 'vi' });
    vi.mocked(h.deps.dictionary.lookupDictionaryDetails).mockResolvedValueOnce({
      query: '銀行',
      entry: sampleEntry,
      characters: [],
      suggestions: []
    });
    vi.mocked(h.deps.dictionary.localizeDictionaryEntry).mockClear();
    vi.mocked(h.deps.dictionary.translateGoogleFast).mockClear();
    await h.send({ type: 'LOOKUP_DICTIONARY_DETAILS', query: '銀行' });
    expect(h.deps.dictionary.localizeDictionaryEntry).not.toHaveBeenCalled();
    expect(h.deps.dictionary.translateGoogleFast).not.toHaveBeenCalled();
  });

  it('includes uiLocale in GET_NOTEBOOK_STATE and localizes sample NotebookLM session and export payloads', async () => {
    const hEn = createRouterHarness({ uiLocale: 'en' });
    const nbStateEn = await hEn.send(
      { type: 'GET_NOTEBOOK_STATE' },
      { url: 'https://notebooklm.google.com/notebook/abc' }
    );
    expect(nbStateEn.response).toMatchObject({ ok: true, uiLocale: 'en' });

    vi.mocked(hEn.deps.liveSession.getArchive).mockResolvedValueOnce([]);
    vi.mocked(hEn.deps.liveSession.ensureSession).mockResolvedValueOnce({
      id: 'empty-1',
      meetingCode: 'meet-session',
      title: 'Empty',
      startedAt: 1,
      updatedAt: 1,
      segments: []
    });
    const sampleEn = (await hEn.send({
      type: 'PREPARE_NOTEBOOKLM',
      useSampleIfEmpty: true
    })).response as { ok: boolean; title: string; content: string; mdContent: string };
    expect(sampleEn.ok).toBe(true);
    expect(sampleEn.title).toContain('Sample test meeting');
    expect(sampleEn.content).toContain('Good morning everyone');
    expect(sampleEn.content).toContain('Context note for NotebookLM:');
    expect(sampleEn.mdContent).toContain('MEETING CAPTIONS TRANSCRIPT');

    const payloadEn = vi.mocked(hEn.deps.storage.setPendingNotebookLMPayload).mock.calls[0][0];
    expect(payloadEn?.exportOptions?.locale).toBe('en');

    const hVi = createRouterHarness({ uiLocale: 'vi' });
    const nbStateVi = await hVi.send(
      { type: 'GET_NOTEBOOK_STATE' },
      { url: 'https://notebooklm.google.com/notebook/abc' }
    );
    expect(nbStateVi.response).toMatchObject({ ok: true, uiLocale: 'vi' });

    vi.mocked(hVi.deps.liveSession.getArchive).mockResolvedValueOnce([]);
    vi.mocked(hVi.deps.liveSession.ensureSession).mockResolvedValueOnce({
      id: 'empty-2',
      meetingCode: 'meet-session',
      title: 'Empty',
      startedAt: 1,
      updatedAt: 1,
      segments: []
    });
    const sampleVi = (await hVi.send({
      type: 'PREPARE_NOTEBOOKLM',
      useSampleIfEmpty: true
    })).response as { ok: boolean; title: string; content: string; mdContent: string };
    expect(sampleVi.ok).toBe(true);
    expect(sampleVi.title).toContain('Cuộc họp kiểm thử');
    expect(sampleVi.content).toContain('Chào buổi sáng mọi người');
    expect(sampleVi.mdContent).toContain('BIÊN BẢN PHỤ ĐỀ CUỘC HỌP');
  });

  it('guards NOTEBOOK_EXPORT_STATUS by NotebookLM origin, validates shape, persists, and broadcasts', async () => {
    const h = createRouterHarness();
    const status = {
      payloadId: 'nblm-123',
      kind: 'captions' as const,
      state: 'success' as const,
      message: 'Caption source pasted and saved to Notebook automatically!',
      timestamp: 1_700_000_000_000
    };

    // Non-NotebookLM senders are ignored.
    for (const sender of [
      { url: 'https://example.com/' },
      { url: 'https://notebooklm.google.com.evil.example/notebook/1' },
      { url: undefined }
    ]) {
      expect((await h.send({ type: 'NOTEBOOK_EXPORT_STATUS', status }, sender)).response).toEqual({
        ok: false
      });
    }
    expect(h.deps.storage.setNotebookExportStatus).not.toHaveBeenCalled();
    expect(h.deps.siteEvents.notifyNotebookExportStatus).not.toHaveBeenCalled();

    // Malformed status from NotebookLM origin is rejected.
    expect(
      (
        await h.send(
          {
            type: 'NOTEBOOK_EXPORT_STATUS',
            status: { ...status, state: 'bogus' as never }
          },
          { url: 'https://notebooklm.google.com/notebook/abc' }
        )
      ).response
    ).toMatchObject({ ok: false });
    expect(h.deps.storage.setNotebookExportStatus).not.toHaveBeenCalled();
    expect(h.deps.siteEvents.notifyNotebookExportStatus).not.toHaveBeenCalled();

    // Both notebooklm.google.com and notebook.google.com are accepted, persisted, and broadcast.
    expect(
      (
        await h.send(
          { type: 'NOTEBOOK_EXPORT_STATUS', status },
          { url: 'https://notebook.google.com/notebook/abc' }
        )
      ).response
    ).toEqual({ ok: true });
    expect(h.deps.storage.setNotebookExportStatus).toHaveBeenCalledWith(status);
    expect(h.deps.siteEvents.notifyNotebookExportStatus).toHaveBeenCalledWith(status);

    const vocabStatus = { ...status, payloadId: 'nblm-v-1', kind: 'vocabulary' as const };
    expect(
      (
        await h.send(
          { type: 'NOTEBOOK_EXPORT_STATUS', status: vocabStatus },
          { url: 'https://notebooklm.google.com/u/0/notebook/xyz' }
        )
      ).response
    ).toEqual({ ok: true });
    expect(h.deps.storage.setNotebookExportStatus).toHaveBeenLastCalledWith(vocabStatus);
    expect(h.deps.siteEvents.notifyNotebookExportStatus).toHaveBeenLastCalledWith(vocabStatus);
  });

  it('handles GRANT_ONLINE_TRANSLATION_CONSENT with sender validation, unified consent origins, optional validated mode, and public-only response', async () => {
    const h = createRouterHarness({
      hostedAiBaseUrl: ' https://worker.duno.example ',
      geminiApiKey: 'AIzaSecretNeverLeak',
      pageOnlineConsent: false,
      pageHostedConsent: false,
      captionOnlineConsent: false,
      pageTranslationMode: 'ai_first'
    });

    for (const badSender of [
      { url: undefined },
      { url: 'file:///tmp/local.html' },
      { url: 'chrome-extension://other-ext-id/page.html' }
    ]) {
      expect(
        (
          await h.send(
            { type: 'GRANT_ONLINE_TRANSLATION_CONSENT' } as unknown as RuntimeMessage,
            badSender
          )
        ).response
      ).toMatchObject({ ok: false });
    }
    expect(h.deps.storage.saveSettings).not.toHaveBeenCalled();

    const granted = await h.send(
      {
        type: 'GRANT_ONLINE_TRANSLATION_CONSENT',
        pageTranslationMode: 'google_first'
      } as unknown as RuntimeMessage,
      { url: 'https://example.com/article', tab: { id: 12, url: 'https://example.com/article' } as chrome.tabs.Tab }
    );
    expect(h.deps.storage.saveSettings).toHaveBeenCalledWith({
      captionOnlineConsent: true,
      pageOnlineConsent: true,
      pageHostedConsent: true,
      captionConsentOrigin: 'https://worker.duno.example',
      pageConsentOrigin: 'https://worker.duno.example',
      pageTranslationMode: 'google_first'
    });
    expect(granted.response).toMatchObject({
      ok: true,
      settings: {
        pageOnlineConsent: true,
        pageHostedConsent: true,
        pageTranslationMode: 'google_first'
      }
    });
    expect(JSON.stringify(granted.response)).not.toContain('AIzaSecretNeverLeak');

    // Extension sender (e.g. Side Panel) works too and ignores invalid mode values
    await h.send(
      {
        type: 'GRANT_ONLINE_TRANSLATION_CONSENT',
        pageTranslationMode: 'invalid_mode'
      } as unknown as RuntimeMessage,
      { url: SIDEPANEL_URL }
    );
    expect(h.deps.storage.saveSettings).toHaveBeenLastCalledWith({
      captionOnlineConsent: true,
      pageOnlineConsent: true,
      pageHostedConsent: true,
      captionConsentOrigin: 'https://worker.duno.example',
      pageConsentOrigin: 'https://worker.duno.example'
    });
  });

  it('guards PREPARE_VOCAB_NOTEBOOKLM to extension senders, validates vocabNotebookUrl independently, and persists kind: vocabulary payload', async () => {
    const h = createRouterHarness({
      uiLocale: 'en',
      defaultNotebookUrl: 'https://notebooklm.google.com/notebook/captions-only',
      vocabNotebookUrl: ''
    });
    const sidePanelSender = { url: `${EXT_BASE}sidepanel.html` };
    const vocabItem = {
      id: 'v-1',
      dedupKey: 'k-1',
      word: '潛力',
      traditional: '潛力',
      simplified: '潜力',
      pinyin: 'qián lì',
      hanViet: 'tiềm lực',
      meaning: 'potential',
      contextSentence: '這個市場很有潛力。',
      createdAt: 1_700_000_000_000,
      updatedAt: 1_700_000_000_000
    };

    // Non-extension and foreign-extension senders are rejected.
    for (const sender of [
      { url: 'https://example.com/' },
      { url: 'https://notebooklm.google.com/notebook/vocab-1' },
      { url: 'chrome-extension://other-id/sidepanel.html' },
      { url: undefined }
    ]) {
      const blocked = await h.send(
        {
          type: 'PREPARE_VOCAB_NOTEBOOKLM',
          targetNotebookUrl: 'https://notebook.google.com/notebook/vocab-1',
          items: [vocabItem]
        },
        sender
      );
      expect(blocked.response).toEqual({ ok: false });
    }
    expect(h.deps.storage.setPendingNotebookLMPayload).not.toHaveBeenCalled();
    expect(h.deps.tabs.createTab).not.toHaveBeenCalled();

    // Empty vocabulary list rejects cleanly.
    const emptyRes = await h.send(
      {
        type: 'PREPARE_VOCAB_NOTEBOOKLM',
        targetNotebookUrl: 'https://notebook.google.com/notebook/vocab-1'
      },
      sidePanelSender
    );
    expect(emptyRes.response).toEqual({ ok: false, error: 'EMPTY_VOCABULARY' });

    // Missing vocabNotebookUrl does NOT fall back to defaultNotebookUrl.
    vi.mocked(h.deps.vocabulary.list).mockResolvedValueOnce([vocabItem]);
    const missingUrl = await h.send(
      { type: 'PREPARE_VOCAB_NOTEBOOKLM' },
      sidePanelSender
    );
    expect(missingUrl.response).toEqual({ ok: false, error: 'MISSING_VOCAB_NOTEBOOK' });
    expect(h.deps.tabs.createTab).not.toHaveBeenCalled();

    // Falls back to saved vocabulary DB list and settings.vocabNotebookUrl when omitted.
    await h.deps.storage.saveSettings({
      vocabNotebookUrl: 'https://notebook.google.com/notebook/vocab-saved'
    });
    vi.mocked(h.deps.vocabulary.list).mockResolvedValueOnce([vocabItem]);
    const fromDb = await h.send(
      { type: 'PREPARE_VOCAB_NOTEBOOKLM' },
      sidePanelSender
    );
    expect(fromDb.response).toMatchObject({
      ok: true,
      itemCount: 1,
      title: expect.stringContaining('1'),
      content: expect.stringContaining('潛力')
    });
    expect(h.deps.vocabulary.list).toHaveBeenCalledTimes(3);
    expect(h.deps.storage.setPendingNotebookLMPayload).toHaveBeenLastCalledWith(
      expect.objectContaining({
        kind: 'vocabulary',
        segmentCount: 1,
        targetNotebookUrl: 'https://notebook.google.com/notebook/vocab-saved',
        exportOptions: { locale: 'en' }
      })
    );
    expect(h.deps.tabs.createTab).toHaveBeenLastCalledWith({
      url: 'https://notebook.google.com/notebook/vocab-saved',
      active: true
    });

    // Uses non-empty snapshot passed from Side Panel and explicit targetNotebookUrl.
    vi.mocked(h.deps.vocabulary.list).mockClear();
    const fromSnapshot = await h.send(
      {
        type: 'PREPARE_VOCAB_NOTEBOOKLM',
        targetNotebookUrl: 'notebooklm.google.com/notebook/vocab-override',
        items: [vocabItem, { ...vocabItem, id: 'v-2', dedupKey: 'k-2', word: '銀行' }]
      },
      sidePanelSender
    );
    expect(fromSnapshot.response).toMatchObject({ ok: true, itemCount: 2 });
    expect(h.deps.vocabulary.list).not.toHaveBeenCalled();
    expect(h.deps.tabs.createTab).toHaveBeenLastCalledWith({
      url: 'https://notebooklm.google.com/notebook/vocab-override',
      active: true
    });
  });
});

