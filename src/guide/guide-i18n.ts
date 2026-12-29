import type { SaveVocabularyInput, UiLocale } from '../shared/types';

export type GuideLocale = UiLocale;

export interface SampleCharReading { ch: string; py: string; hv: string; }
export interface SampleToken {
  text: string;
  pinyin?: string;
  hanViet?: string;
  punct?: boolean;
  highlight?: boolean;
  chars?: SampleCharReading[];
}
export interface SampleVocabEntry {
  word: string;
  pinyin: string;
  hanViet: string;
  meaning: Record<GuideLocale, string>;
}

export const DINGMEI_EXAMPLE = {
  sentence: '然后他们管这种叫“顶美”',
  modelBadge: 'Gemini Translate · gemini-3.1-flash-lite',
  tokens: [
    { text: '然后', pinyin: 'rán hòu', hanViet: 'nhiên hậu', chars: [{ ch: '然', py: 'rán', hv: 'nhiên' }, { ch: '后', py: 'hòu', hv: 'hậu' }] },
    { text: '他们', pinyin: 'tā men', hanViet: 'tha môn', chars: [{ ch: '他', py: 'tā', hv: 'tha' }, { ch: '们', py: 'men', hv: 'môn' }] },
    { text: '管', pinyin: 'guǎn', hanViet: 'quản', chars: [{ ch: '管', py: 'guǎn', hv: 'quản' }] },
    { text: '这种', pinyin: 'zhè zhǒng', hanViet: 'giá chủng', chars: [{ ch: '这', py: 'zhè', hv: 'giá' }, { ch: '种', py: 'zhǒng', hv: 'chủng' }] },
    { text: '叫', pinyin: 'jiào', hanViet: 'khiếu', chars: [{ ch: '叫', py: 'jiào', hv: 'khiếu' }] },
    { text: '“', punct: true },
    { text: '顶美', pinyin: 'dǐng měi', hanViet: 'đỉnh mỹ', highlight: true, chars: [{ ch: '顶', py: 'dǐng', hv: 'đỉnh' }, { ch: '美', py: 'měi', hv: 'mỹ' }] },
    { text: '”', punct: true }
  ] as readonly SampleToken[],
  translation: {
    vi: 'Thế rồi họ gọi kiểu này là "đỉnh của chóp".',
    en: 'And then they call this type "drop-dead gorgeous".',
    'zh-TW': '然後他們管這種叫「頂美」（美到天花板）。'
  } satisfies Record<GuideLocale, string>,
  vocab: [
    {
      word: '顶美', pinyin: 'dǐng měi', hanViet: 'đỉnh mỹ',
      meaning: { vi: 'Đỉnh của chóp / Đẹp hết nước chấm', en: 'Top-tier beauty / Drop-dead gorgeous', 'zh-TW': '頂級美女／極致美貌（網路流行語）' }
    },
    {
      word: '管这种叫', pinyin: 'guǎn zhè zhǒng jiào', hanViet: 'quản giá chủng khiếu',
      meaning: { vi: 'Gọi cái kiểu này là...', en: 'Call this kind/type...', 'zh-TW': '把這種稱作……（口語用法）' }
    }
  ] as readonly SampleVocabEntry[],
  impliedMeaning: {
    vi: '"顶美" (đỉnh mỹ) là cách nói lóng của giới trẻ Trung Quốc, tương đương với "đỉnh của chóp" hay "đẹp hết nước chấm" trong tiếng Việt. Cụm từ này thường mang sắc thái cảm thán, đôi khi có chút mỉa mai hoặc cường điệu hóa tùy vào ngữ cảnh.',
    en: '"顶美" (dǐng měi) is Chinese youth slang roughly equivalent to "drop-dead gorgeous" or "peak beauty." It usually carries an exclamatory tone and can occasionally feel exaggerated or mildly ironic depending on context.',
    'zh-TW': '「顶美」是中國年輕族群的網路流行語，意思是「頂級美女／美到天花板」。語氣通常帶有驚嘆，有時視語境也可能略帶誇張或調侃。'
  } satisfies Record<GuideLocale, string>
} as const;

export function buildSampleVocabInput(entry: SampleVocabEntry, locale: GuideLocale): SaveVocabularyInput {
  return {
    word: entry.word,
    simplified: entry.word,
    pinyin: entry.pinyin,
    hanViet: entry.hanViet,
    meaning: entry.meaning[locale],
    contextSentence: DINGMEI_EXAMPLE.sentence
  };
}

export function isMacPlatform(
  nav: Pick<Navigator, 'platform' | 'userAgent'> | undefined = typeof navigator !== 'undefined' ? navigator : undefined
): boolean {
  return /mac|iphone|ipad|ipod/i.test(`${nav?.platform ?? ''} ${nav?.userAgent ?? ''}`);
}

export function resolveInitialGuideLocale(uiLocale?: UiLocale, navLang?: string): GuideLocale {
  if (uiLocale === 'zh-TW') return 'zh-TW';
  if (uiLocale === 'en') {
    const lang = navLang ?? (typeof navigator !== 'undefined' ? navigator.language : '');
    return /^zh-(TW|HK|MO|Hant)(-|$)/i.test(lang) ? 'zh-TW' : 'en';
  }
  return 'vi';
}

export interface GuideCopy {
  pageTitle: string;
  brandTitle: string;
  brandSubtitle: string;
  stepLabels: [string, string, string, string, string];
  back: string; next: string; finish: string; skip: string; doneBanner: string;
  popovers: Array<{ title: string; body: string; tip: string }>;
  step1: {
    kicker: string; title: string; lead: string;
    siteTitle: string; siteDesc: string; siteBtn: string; siteNote: string;
    consentTitle: string; consentDesc: string; consentBtn: string;
    badgeGranted: string; badgePending: string; permError: string; consentError: string;
  };
  step2: {
    kicker: string; title: string; lead: string;
    authorName: string; authorMeta: string;
    pillPinyin: string; pillHanViet: string; pillChars: string;
    selectionHint: string; floatingLabel: string; oneClickBtn: string;
    cardTitle: string; vocabHeading: string; impliedHeading: string;
    saveBtn: string; savedBtn: string; saveError: string; offlineBadge: string;
    shortcutHoverTitle: string; shortcutHoverDesc: string;
    shortcutCardTitle: string; shortcutCardDesc: string;
  };
  step3: {
    kicker: string; title: string; lead: string;
    saveHeroBtn: string; savedHeroBadge: string; pendingHeroBadge: string; contextLabel: string;
    cards: Array<{ title: string; desc: string; chips: string[] }>;
  };
  step4: {
    kicker: string; title: string; lead: string;
    mockStatus: string; mockZh: string; mockPy: string; mockTr: string;
    pipTitle: string; pipDesc: string; shortcutTitle: string; shortcutDesc: string;
  };
  step5: {
    kicker: string; title: string; lead: string;
    s1Title: string; s1Desc: string; s1Placeholder: string;
    s2Title: string; s2Desc: string; s2Btn: string; statusMock: string;
  };
}

export const GUIDE_COPY: Record<GuideLocale, GuideCopy> = {
  vi: {
    pageTitle: 'Duno — Hướng dẫn tương tác (5 bước)',
    brandTitle: 'Duno — Hướng dẫn nhanh',
    brandSubtitle: 'Làm quen đọc tiếng Trung, Gemini Translate, phụ đề họp và NotebookLM trong 1 phút',
    stepLabels: ['Kích hoạt', 'Đọc & Dịch', 'Từ vựng', 'Phụ đề', 'NotebookLM'],
    back: 'Quay lại', next: 'Tiếp tục', finish: 'Hoàn tất', skip: 'Bỏ qua',
    doneBanner: 'Bạn đã sẵn sàng! Mở biểu tượng Duno trên thanh công cụ Chrome bất cứ lúc nào để mở Side Panel.',
    popovers: [
      { title: 'Bước 1 · Kích hoạt nhanh', body: 'Cấp quyền đọc trang web và bật Gemini Translate một lần để dùng cả phụ đề lẫn dịch trang.', tip: 'Bạn có thể thu hồi hoặc chỉ cấp riêng từng trang (+ Trang này) trong Side Panel bất cứ lúc nào.' },
      { title: 'Bước 2 · Thử đọc & dịch thật', body: 'Bôi đen câu tiếng Trung để hiện icon nổi hoặc bấm nút xem thẻ Gemini Translate. Thử giữ Alt/Option + rê chuột vào “顶美”.', tip: 'Hàm ý (slang & sắc thái) được giải thích ngay trong thẻ dịch để bạn hiểu tự nhiên như người bản xứ.' },
      { title: 'Bước 3 · Lưu vào sổ từ vựng', body: 'Bấm “Lưu” để thêm “顶美” cùng câu ngữ cảnh sạch vào Kho Từ vựng thật của Duno.', tip: 'Từ vựng đã lưu đồng bộ tức thì với tab Từ vựng trong Side Panel.' },
      { title: 'Bước 4 · Phụ đề họp & PiP', body: 'Bật CC trên Meet, Teams, Zoom hoặc YouTube để xem phụ đề song ngữ và tách cửa sổ nổi (PiP).', tip: 'Nhấn Alt+W / Ctrl+Shift+W để giữ phụ đề luôn nổi trên cùng khi chuyển tab.' },
      { title: 'Bước 5 · Xuất NotebookLM im lặng', body: 'Dán link Notebook mặc định một lần. Duno tự dán nguồn im lặng và báo trạng thái ngay trong Side Panel.', tip: 'Không còn popup nổi che màn hình trên trang NotebookLM.' }
    ],
    step1: {
      kicker: 'Bước 1 / 5', title: 'Kích hoạt nhanh trong 2 chạm',
      lead: 'Quyền truy cập trang web và quyền dịch trực tuyến tách bạch để bạn luôn kiểm soát dữ liệu.',
      siteTitle: 'Quyền truy cập trang web',
      siteDesc: 'Cho phép Duno hiển thị Pinyin, tra từ khi rê chuột và dịch đoạn văn trên các trang bạn mở.',
      siteBtn: 'Cho phép tất cả trang web',
      siteNote: 'Thích thận trọng hơn? Bạn có thể để trống ở đây và bấm “+ Trang này” ngay trong thanh trên cùng của Side Panel.',
      consentTitle: 'Gemini Translate (Phụ đề & Dịch trang)',
      consentDesc: 'Duno dùng mã cài đặt ngẫu nhiên để giới hạn lượt dịch. Google có thể cho người đánh giá xem nội dung gửi đến Gemini miễn phí. Không gửi dữ liệu cá nhân hay bí mật.',
      consentBtn: 'Cho phép Gemini Translate',
      badgeGranted: '✅ Đã cấp quyền', badgePending: 'Chưa bật',
      permError: 'Không cấp được quyền truy cập trang web. Bạn vẫn có thể cấp riêng từng trang trong Side Panel.',
      consentError: 'Không lưu được quyền dịch trực tuyến. Vui lòng thử lại.'
    },
    step2: {
      kicker: 'Bước 2 / 5', title: 'Đọc web, Icon nổi, Phím tắt & Gemini Translate',
      lead: 'Thử trực tiếp ngay trên một bình luận tiếng Trung đời thực có từ lóng.',
      authorName: '小琳 · Bình luận mạng xã hội', authorMeta: 'Ví dụ tương tác · Pinyin bật sẵn',
      pillPinyin: 'Pinyin', pillHanViet: 'Hán Việt', pillChars: 'Từng chữ',
      selectionHint: 'Bôi đen một phần câu để hiện icon Duno nổi, hoặc bấm nút bên cạnh:',
      floatingLabel: 'Duno', oneClickBtn: 'Bấm xem thẻ Gemini Translate',
      cardTitle: 'Dịch trang', vocabHeading: 'Từ vựng nổi bật', impliedHeading: 'Hàm ý',
      saveBtn: 'Lưu', savedBtn: '✅ Đã lưu', saveError: 'Chưa lưu được từ vựng.', offlineBadge: 'Tra nhanh offline',
      shortcutHoverTitle: 'Tra từ offline', shortcutHoverDesc: 'Rê chuột vào “顶美” để xem nhanh Pinyin & nghĩa.',
      shortcutCardTitle: 'Mở thẻ Gemini Translate', shortcutCardDesc: 'Rê chuột lên câu để xem bản dịch, từ vựng & hàm ý.'
    },
    step3: {
      kicker: 'Bước 3 / 5', title: 'Học & xuất từ vựng cá nhân',
      lead: 'Lưu thử “顶美” vào kho từ vựng thật rồi khám phá các cách ôn tập tích hợp sẵn.',
      saveHeroBtn: 'Lưu “顶美” vào Từ vựng', savedHeroBadge: '✅ Đã lưu vào Từ vựng', pendingHeroBadge: 'Chưa lưu',
      contextLabel: 'Ngữ cảnh:',
      cards: [
        { title: 'Vocabulary NotebookLM', desc: 'Gắn một Notebook riêng cho từ vựng và gửi danh sách từ đã lưu chỉ bằng 1 chạm.', chips: ['Notebook riêng', 'Tự động dán'] },
        { title: 'Copy cho Quizlet / Anki', desc: 'Sao chép dạng TSV 2 cột chuẩn sạch (mặt trước / mặt sau) để nhập thẳng vào Quizlet hoặc Anki.', chips: ['TSV 2 cột', 'Sao lưu JSON/CSV'] },
        { title: 'Từ đã biết (Known Words)', desc: 'Đánh dấu từ quen thuộc và lọc theo ngưỡng HSK để tự ẩn Pinyin của những từ bạn đã nắm.', chips: ['HSK 1–6', 'Đồng bộ Phồn/Giản'] }
      ]
    },
    step4: {
      kicker: 'Bước 4 / 5', title: 'Phụ đề song ngữ trực tiếp & PiP',
      lead: 'Hỗ trợ xuyên suốt các nền tảng họp và video phổ biến với khung phụ đề nổi linh hoạt.',
      mockStatus: 'Trực tiếp · Meet / YouTube',
      mockZh: '我们今天先看第二季的产品进度。', mockPy: 'wǒ men jīn tiān xiān kàn dì èr jì de chǎn pǐn jìn dù.',
      mockTr: 'Hôm nay chúng ta xem trước tiến độ sản phẩm quý hai.',
      pipTitle: 'Khung phụ đề nổi & Picture-in-Picture',
      pipDesc: 'Nhấn Alt+W / Ctrl+Shift+W (hoặc nút ⧉ Tách cửa sổ) để đưa phụ đề lên cửa sổ luôn nổi khi chuyển tab.',
      shortcutTitle: 'Tra & hiểu ngay câu phụ đề',
      shortcutDesc: 'Giữ Alt / Option + Shift và rê chuột lên dòng phụ đề bất kỳ để mở thẻ giải thích Gemini Translate.'
    },
    step5: {
      kicker: 'Bước 5 / 5', title: 'Xuất sang Google NotebookLM (Im lặng)',
      lead: 'Chỉ thiết lập link Notebook mặc định đúng một lần — mọi thao tác dán diễn ra gọn gàng phía sau.',
      s1Title: 'Dán link Notebook mặc định',
      s1Desc: 'Mở notebook.google.com, sao chép đường link và dán vào tab NotebookLM trong Side Panel.',
      s1Placeholder: 'https://notebook.google.com/notebook/your-notebook-id',
      s2Title: 'Bấm gửi & theo dõi ngay trong Side Panel',
      s2Desc: 'Duno tự mở/tìm tab NotebookLM, dán nội dung im lặng không hiện popup nổi và cập nhật trạng thái trực tiếp.',
      s2Btn: 'Gửi sang Google NotebookLM',
      statusMock: '✅ Đã dán & lưu nguồn tự động vào NotebookLM (báo trực tiếp trong Side Panel).'
    }
  },
  en: {
    pageTitle: 'Duno — Interactive Guide (5 Steps)',
    brandTitle: 'Duno — Quick Guide',
    brandSubtitle: 'Master Chinese web reading, Gemini Translate, live captions, and NotebookLM in 1 minute',
    stepLabels: ['Activate', 'Read & Translate', 'Vocabulary', 'Live Captions', 'NotebookLM'],
    back: 'Back', next: 'Next', finish: 'Finish', skip: 'Skip',
    doneBanner: 'You are all set! Click the Duno icon in Chrome’s toolbar anytime to open the Side Panel.',
    popovers: [
      { title: 'Step 1 · Quick Activation', body: 'Grant Website Access and allow Gemini Translate once so both Live Captions and Page Translation work seamlessly.', tip: 'Prefer per-site access? Leave All Sites off here and use “+ This site” in the Side Panel.' },
      { title: 'Step 2 · Try Reading & Translating', body: 'Select part of the Chinese comment to reveal the floating icon, or click the preview button. Hold Alt/Option and hover “顶美”.', tip: 'Implied meaning and slang nuance appear right inside the Gemini Translate card.' },
      { title: 'Step 3 · Save to Vocabulary', body: 'Click “Save” to store “顶美” with its clean context sentence in your real Duno Vocabulary list.', tip: 'Saved items sync instantly to the Vocabulary tab in the Side Panel.' },
      { title: 'Step 4 · Live Captions & PiP', body: 'Turn on CC on Meet, Teams, Zoom, or YouTube for bilingual captions and an always-on-top PiP window.', tip: 'Press Alt+W / Ctrl+Shift+W to pop out captions while switching tabs.' },
      { title: 'Step 5 · Silent NotebookLM Export', body: 'Paste your default Notebook URL once. Duno pastes silently and reports status right inside the Side Panel.', tip: 'No floating helper popup injected on NotebookLM anymore.' }
    ],
    step1: {
      kicker: 'Step 1 / 5', title: 'Quick activation in 2 clicks',
      lead: 'Website permissions and online translation consent are separated so you stay in control.',
      siteTitle: 'Website Access',
      siteDesc: 'Allows Duno to render Pinyin, hover dictionary lookup, and page translation on websites you visit.',
      siteBtn: 'Allow all websites',
      siteNote: 'Prefer tighter control? Skip this here and click “+ This site” in the Side Panel bar for individual websites.',
      consentTitle: 'Gemini Translate (Captions & Page)',
      consentDesc: 'Duno uses a random install ID to limit usage. Google reviewers may read text sent to free Gemini. Do not send personal or confidential data.',
      consentBtn: 'Allow Gemini Translate',
      badgeGranted: '✅ Granted', badgePending: 'Not enabled',
      permError: 'Could not grant website access. You can still grant individual sites from the Side Panel.',
      consentError: 'Could not save online translation consent. Please try again.'
    },
    step2: {
      kicker: 'Step 2 / 5', title: 'Web Reading, Floating Icon, Shortcuts & Gemini Translate',
      lead: 'Try it live on a real social comment containing Chinese slang.',
      authorName: 'Xiaolin · Social comment', authorMeta: 'Interactive sample · Pinyin ON by default',
      pillPinyin: 'Pinyin', pillHanViet: 'Hán Việt', pillChars: 'Characters',
      selectionHint: 'Select any Chinese text to reveal the floating Duno icon, or click:',
      floatingLabel: 'Duno', oneClickBtn: 'Open Gemini Translate card',
      cardTitle: 'Page Translation', vocabHeading: 'Key Vocabulary', impliedHeading: 'Implied Meaning',
      saveBtn: 'Save', savedBtn: '✅ Saved', saveError: 'Could not save vocabulary item.', offlineBadge: 'Offline lookup',
      shortcutHoverTitle: 'Offline lookup', shortcutHoverDesc: 'Hover “顶美” for instant Pinyin & definition.',
      shortcutCardTitle: 'Open Gemini Translate card', shortcutCardDesc: 'Hover the sentence for translation, vocab & nuance.'
    },
    step3: {
      kicker: 'Step 3 / 5', title: 'Study & export your Vocabulary',
      lead: 'Save “顶美” to your real Vocabulary store and explore built-in review workflows.',
      saveHeroBtn: 'Save “顶美” to Vocabulary', savedHeroBadge: '✅ Saved to Vocabulary', pendingHeroBadge: 'Not saved yet',
      contextLabel: 'Context:',
      cards: [
        { title: 'Vocabulary NotebookLM', desc: 'Attach a dedicated Vocabulary Notebook and send saved words in one click.', chips: ['Dedicated URL', 'Silent paste'] },
        { title: 'Copy for Quizlet / Anki', desc: 'Copy clean 2-column TSV flashcards ready to import into Quizlet or Anki.', chips: ['2-col TSV', 'JSON/CSV backup'] },
        { title: 'Known Words', desc: 'Mark familiar words and filter by HSK level to automatically hide Pinyin you already know.', chips: ['HSK 1–6', 'Trad/Simp sync'] }
      ]
    },
    step4: {
      kicker: 'Step 4 / 5', title: 'Live bilingual captions & PiP',
      lead: 'Works across popular meeting and video platforms with a flexible floating overlay.',
      mockStatus: 'Live · Meet / YouTube',
      mockZh: '我们今天先看第二季的产品进度。', mockPy: 'wǒ men jīn tiān xiān kàn dì èr jì de chǎn pǐn jìn dù.',
      mockTr: 'Today let us check our Q2 product progress first.',
      pipTitle: 'Floating Overlay & Picture-in-Picture',
      pipDesc: 'Press Alt+W / Ctrl+Shift+W (or click ⧉ Pop out) to keep captions always on top across tabs.',
      shortcutTitle: 'Deep-dive any caption line',
      shortcutDesc: 'Hold Alt / Option + Shift and hover a caption sentence to open Gemini Translate study notes.'
    },
    step5: {
      kicker: 'Step 5 / 5', title: 'Silent Google NotebookLM Export',
      lead: 'Paste your default Notebook URL once — Duno pastes silently and reports status in the Side Panel.',
      s1Title: 'Paste your default Notebook URL',
      s1Desc: 'Open notebook.google.com, copy the URL, and paste it in the Side Panel NotebookLM tab.',
      s1Placeholder: 'https://notebook.google.com/notebook/your-notebook-id',
      s2Title: 'Send & track status inside Side Panel',
      s2Desc: 'Duno finds your NotebookLM tab, silently pastes the source without floating popups, and updates status inline.',
      s2Btn: 'Send to Google NotebookLM',
      statusMock: '✅ Source pasted and saved automatically in NotebookLM (reported in Side Panel).'
    }
  },
  'zh-TW': {
    pageTitle: 'Duno — 互動式新手教學（5 步驟）',
    brandTitle: 'Duno — 快速入門',
    brandSubtitle: '1 分鐘掌握中文網頁閱讀、Gemini 翻譯、即時字幕與 NotebookLM',
    stepLabels: ['快速啟用', '閱讀翻譯', '單字本', '即時字幕', 'NotebookLM'],
    back: '上一步', next: '下一步', finish: '完成', skip: '略過',
    doneBanner: '設定完成！隨時點擊 Chrome 工具列的 Duno 圖示即可開啟側邊欄。',
    popovers: [
      { title: '步驟 1 · 快速啟用', body: '授權網站存取與 Gemini 翻譯一次，即可同時使用即時字幕與網頁翻譯。', tip: '想單獨授權？可在此略過，改到側邊欄頂部點選「僅允許此網站」。' },
      { title: '步驟 2 · 互動閱讀與翻譯', body: '選取中文留言即可叫出浮動圖示，或點擊按鈕預覽 Gemini 翻譯卡。也可按住 Alt/Option 指向「顶美」。', tip: '流行語與言外之意會直接顯示在翻譯卡片中，幫助你掌握語氣。' },
      { title: '步驟 3 · 儲存至單字本', body: '點擊「儲存」，將「顶美」與乾淨的例句寫入真正的 Duno 單字本。', tip: '儲存後會立即同步到側邊欄的「單字本」分頁。' },
      { title: '步驟 4 · 即時字幕與子母畫面', body: '在 Meet、Teams、Zoom 或 YouTube 開啟字幕（CC），即可享受雙語字幕與置頂視窗。', tip: '按下 Alt+W / Ctrl+Shift+W 可將字幕彈出成置頂視窗（PiP）。' },
      { title: '步驟 5 · 靜默匯出 NotebookLM', body: '只需貼上預設筆記本網址一次，Duno 會靜默自動貼上並在側邊欄回報狀態。', tip: 'NotebookLM 頁面不再顯示遮擋畫面的浮動提示卡。' }
    ],
    step1: {
      kicker: '步驟 1 / 5', title: '兩鍵快速啟用',
      lead: '網站存取權限與線上翻譯授權分開管理，讓你隨時掌握資料去向。',
      siteTitle: '網站存取權限',
      siteDesc: '允許 Duno 在瀏覽的網頁顯示拼音、游標查詞與段落翻譯。',
      siteBtn: '允許所有網站',
      siteNote: '想更精準控制？可在此略過，稍後於側邊欄點選「僅允許此網站」。',
      consentTitle: 'Gemini 翻譯（字幕與網頁）',
      consentDesc: 'Duno 使用隨機安裝識別碼限制用量。Google 審查人員可能查看傳送至免費 Gemini 的內容，請勿傳送個資或機密。',
      consentBtn: '允許 Gemini 翻譯',
      badgeGranted: '✅ 已授權', badgePending: '尚未啟用',
      permError: '無法授權所有網站，仍可於側邊欄針對單一網站授權。',
      consentError: '無法儲存線上翻譯授權，請重試。'
    },
    step2: {
      kicker: '步驟 2 / 5', title: '網頁閱讀、浮動圖示、快捷鍵與 Gemini 翻譯',
      lead: '在含有中國網路流行語的真實留言上親自試試看。',
      authorName: '小琳 · 社群留言', authorMeta: '互動範例 · 預設開啟拼音',
      pillPinyin: 'Pinyin', pillHanViet: '漢越音', pillChars: '逐字',
      selectionHint: '選取部分文字可顯示 Duno 浮動圖示，或直接點擊：',
      floatingLabel: 'Duno', oneClickBtn: '開啟 Gemini 翻譯卡',
      cardTitle: '網頁翻譯', vocabHeading: '重點詞彙', impliedHeading: '言外之意',
      saveBtn: '儲存', savedBtn: '✅ 已儲存', saveError: '無法儲存單字。', offlineBadge: '離線查詞',
      shortcutHoverTitle: '離線查詞', shortcutHoverDesc: '游標移至「顶美」即時顯示拼音與釋義。',
      shortcutCardTitle: '開啟 Gemini 翻譯卡', shortcutCardDesc: '游標移至句子顯示譯文、詞彙與言外之意。'
    },
    step3: {
      kicker: '步驟 3 / 5', title: '整理與匯出個人單字本',
      lead: '將「顶美」存入單字本，並認識內建的複習與匯出功能。',
      saveHeroBtn: '儲存「顶美」到單字本', savedHeroBadge: '✅ 已儲存至單字本', pendingHeroBadge: '尚未儲存',
      contextLabel: '例句：',
      cards: [
        { title: 'Vocabulary NotebookLM', desc: '綁定專用單字本筆記本，一鍵將單字匯出至 NotebookLM。', chips: ['專用網址', '自動貼上'] },
        { title: '複製給 Quizlet / Anki', desc: '複製乾淨的雙欄 TSV 字卡，直接匯入 Quizlet 或 Anki。', chips: ['雙欄 TSV', 'JSON/CSV 備份'] },
        { title: '已學會的字詞', desc: '標記熟悉字詞並依 HSK 等級自動隱藏已知字詞的拼音。', chips: ['HSK 1–6', '繁簡同步'] }
      ]
    },
    step4: {
      kicker: '步驟 4 / 5', title: '雙語即時字幕與子母畫面（PiP）',
      lead: '跨平台支援常見會議與影音網站，搭配彈性浮動字幕框。',
      mockStatus: '即時 · Meet / YouTube',
      mockZh: '我们今天先看第二季的产品进度。', mockPy: 'wǒ men jīn tiān xiān kàn dì èr jì de chǎn pǐn jìn dù.',
      mockTr: '我們今天先看一下第二季的產品進度。',
      pipTitle: '浮動字幕框與子母畫面（PiP）',
      pipDesc: '按下 Alt+W / Ctrl+Shift+W（或點擊 ⧉ 彈出視窗）讓字幕隨時置頂。',
      shortcutTitle: '深度解析字幕句子',
      shortcutDesc: '按住 Alt / Option + Shift 並指向任一字幕行，即可開啟 Gemini 翻譯學習筆記。'
    },
    step5: {
      kicker: '步驟 5 / 5', title: '靜默匯出至 Google NotebookLM',
      lead: '預設筆記本網址只需設定一次，後續匯出會靜默完成並在側邊欄顯示狀態。',
      s1Title: '貼上預設筆記本網址',
      s1Desc: '開啟 notebook.google.com 複製網址，貼到側邊欄的 NotebookLM 分頁。',
      s1Placeholder: 'https://notebook.google.com/notebook/your-notebook-id',
      s2Title: '一鍵傳送並在側邊欄追蹤進度',
      s2Desc: 'Duno 會自動找到 NotebookLM 分頁靜默貼上，不顯示多餘浮動卡，並在側邊欄回報結果。',
      s2Btn: '傳送至 Google NotebookLM',
      statusMock: '✅ 已自動貼上並儲存至 NotebookLM（狀態直接顯示於側邊欄）。'
    }
  }
};
