import { CaptionReadings } from '../shared/learning-readings';
import { GEMINI_MODELS, type GeminiKey } from '../shared/types';
import { CaptionLookup, markLookupToken } from '../shared/caption-lookup';
import { analyzeChineseSentence, evaluateTokenVisualStyle } from '../shared/chinese-nlp';
import { glossItemKey, InlineGlossClient } from '../shared/inline-gloss';
import {
  buildMarkdownExport,
  buildNotebookLMSource,
  formatClockTime
} from '../shared/exporter';
import { testGroqApiKey } from '../shared/groq-whisper';
import {
  computeChronologicalSessionTitles,
  consumePendingDictionaryDetails,
  consumePendingPageTranslation,
  formatLocalDateYYYYMMDD,
  formatLocalTimeHHMM,
  getSettings,
  onSettingsChanged,
  saveSettings,
  setPendingDictionaryDetails,
  setPendingPageTranslation,
  setSiteBlacklist,
  setSiteReadingMode,
  setTranslationMode
} from '../shared/storage';
import {
  ActiveSiteState,
  DEFAULT_OVERLAY_HEIGHT,
  DEFAULT_SETTINGS,
  ExtensionSettings,
  getReadingModeForHost,
  normalizeReadingAppearance,
  ACTIVE_READING_MODES,
  isActiveReadingMode,
  isHostBlacklisted,
  isValidNotebookLMUrl,
  MeetingSession,
  normalizeNotebookLMUrl,
  normalizeSiteHostname,
  PinyinPosition,
  ReadingMode,
  RuntimeMessage,
  SavedNotebookInfo,
  SOURCE_LANGUAGES,
  SpeechLang,
  TARGET_LANGUAGES,
  TranscriptSegment,
  TranslationEngineMode,
  UiLocale,
  VocabularyItem,
  WordLookupMode
} from '../shared/types';
import { matchesVocabularyQuery } from '../shared/vocabulary';
import {
  detectVocabularyImportFormat,
  parseAndValidateVocabularyImport,
  type VocabularyImportPreview
} from '../shared/vocabulary-io';
import { DictionaryEntry } from '../shared/dictionary-types';
import {
  DictionaryDetailsViewData,
  renderDictionaryDetailsView
} from './dictionary-view';
import {
  renderVocabularyImportPreview,
  renderVocabularyList,
  showVocabularyNotice
} from './vocabulary-view';
import { listChineseVoices } from '../shared/speech';
import { MicCaptureState, MicGroqController } from './mic-capture';
import { TranslateTabController } from './translate-view';

let activeLiveSession: MeetingSession | null = null;
let archivedSessions: MeetingSession[] = [];
let selectedTranscriptSessionId = 'live';
let settings: ExtensionSettings;
const captionReadings = new CaptionReadings();
let searchQuery = '';
let autoScroll = true;
let meetTabStatus: {
  hasMeetTab: boolean;
  inRoom: boolean;
  captionDetected: boolean;
  meetingCode: string;
  platform: 'meet' | 'youtube';
} = {
  hasMeetTab: false,
  inRoom: false,
  captionDetected: false,
  meetingCode: '',
  platform: 'meet'
};
let micCaptureState: MicCaptureState = 'idle';
let micCaptureError = '';
let micSeq = 0;
let micController: MicGroqController | null = null;
const explanations = new Map<string, string>();
const EMPTY_SET = new Set<string>();
let readingView = 'card';
let activeSiteState: ActiveSiteState = {
  hostname: null,
  url: '',
  supported: false,
  readingMode: 'off',
  blacklisted: false
};
let dictRequestId = 0;
let lastDictionaryState: DictionaryDetailsViewData | null = null;
let translateController: TranslateTabController | null = null;
let closeActiveCaptionLookup: (() => void) | undefined;
let vocabItems: VocabularyItem[] = [];
let vocabSearchQuery = '';
let pendingVocabImport: {
  format: 'json' | 'csv';
  content: string;
  filename: string;
  preview: VocabularyImportPreview;
} | null = null;
type TopTabId = 'live' | 'dictionary' | 'translate' | 'vocabulary' | 'settings';
let activeTopTab: TopTabId = 'live';

interface ReadingBlock {
  groupId: string;
  speaker: string;
  timestamp: number;
  sourceText: string;
  translatedText: string;
  segments: TranscriptSegment[];
}

const SAMPLE_PREVIEW_SRC: Record<string, string> = {
  zh: '謝謝你！吃看看。抖音很頑固，做幾次就習慣了。',
  en: 'Thank you! Try it out. Once you practice, it gets easy.',
  ja: 'ありがとう！食べてみて。何度かやれば慣れますよ。',
  ko: '고마워요! 먹어 보세요. 몇 번 해 보면 익숙해질 거예요.',
  vi: 'Cảm ơn bạn! Thử xem nhé. Làm vài lần là sẽ quen thôi.',
  fr: 'Merci ! Essaie ça. Avec un peu de pratique, ça devient facile.',
  de: 'Danke! Probier es aus. Nach ein paar Mal gewöhnt man sich daran.',
  es: '¡Gracias! Pruébalo. Con un poco de práctica te acostumbras.',
  th: 'ขอบคุณนะ! ลองชิมดู ทำไม่กี่ครั้งเดี๋ยวก็ชินเอง'
};

const SAMPLE_PREVIEW_TARGET: Record<string, string> = {
  vi: 'Cảm ơn! Ăn thử xem. Douyin rất bướng, làm vài lần sẽ quen.',
  en: 'Thank you! Try it out. Douyin is stubborn, you will get used to it.',
  'zh-TW': '謝謝你！吃看看。抖音很頑固，做幾次就習慣了。',
  'zh-CN': '谢谢你！吃看看。抖音很顽固，做几次就习惯了。',
  ja: 'ありがとう！食べてみて。何回かやればすぐ慣れますよ。',
  ko: '고마워요! 먹어 보세요. 몇 번 해 보면 금방 익숙해져요.',
  fr: 'Merci ! Goûte ça. En le faisant quelques fois, on s’y habitue.',
  de: 'Danke! Probier es mal. Nach ein paar Mal gewöhnt man sich daran.',
  es: '¡Gracias! Pruébalo. Si lo haces varias veces, te acostumbras.'
};

const UI_STRINGS: Record<UiLocale, Record<string, string>> = {
  vi: {
    siteLabel: 'Trang:',
    siteUnsupported: 'Trang trình duyệt (không hỗ trợ)',
    btnBlacklistSite: 'Chặn trang',
    btnUnblacklistSite: 'Bỏ chặn',
    lblReadingMode: 'Chế độ đọc',
    readingOff: 'Tắt',
    readingHanViet: 'Hán Việt',
    readingBoth: 'Cả hai',
    readingCharacters: 'Từng chữ',
    topTabLive: 'Phụ đề',
    topTabDictionary: 'Từ điển',
    topTabTranslate: 'Dịch',
    topTabVocabulary: 'Từ vựng',
    lblDictSearch: 'Tra từ điển tiếng Trung',
    dictSearchPlaceholder: 'Nhập từ hoặc chữ Hán (vd: 潛力, 銀行, 行)...',
    btnDictSearch: 'Tra cứu',
    dictEmptyHint:
      'Nhập từ tiếng Trung (Phồn thể hoặc Giản thể) hoặc bấm "Mở chi tiết" từ cửa sổ tra từ để xem nghĩa, âm Hán Việt và phân tích từng chữ.',
    translatePanelTitle: 'DỊCH VĂN BẢN NGOẠI TUYẾN',
    translatePanelDesc:
      'Dịch tiếng Trung sang tiếng Việt theo chế độ và quyền trong Cài đặt.',
    vocabPanelTitle: 'SỔ TỪ VỰNG CÁ NHÂN',
    vocabPanelDesc:
      'Lưu trữ từ vựng tiếng Trung cùng Pinyin, âm Hán Việt, nghĩa tiếng Việt, câu ngữ cảnh và hỗ trợ xuất/nhập JSON, CSV.',
    lblVocabSearch: 'Tìm từ vựng đã lưu',
    vocabSearchPlaceholder: 'Tìm từ vựng (chữ Hán, Pinyin, Hán Việt, nghĩa)...',
    btnVocabExportJson: 'Xuất JSON',
    btnVocabExportCsv: 'Xuất CSV',
    btnVocabImport: 'Nhập JSON/CSV',
    lblVocabCaptureUrl: 'Lưu URL trang nguồn khi lưu từ vựng (tắt mặc định)',
    quickGroup: 'Cài đặt chung',
    aiGroup: 'Khóa API & mô hình AI',
    generalGroup: 'Giọng đọc, phím tắt & quyền riêng tư',
    viewWeb: 'Web',
    viewPanel: 'Bảng dịch',
    viewMeet: 'Họp',
    viewGroup: 'Cài đặt theo chức năng',
    ytEnabled: 'Bật phụ đề',
    ytNative: 'Ẩn CC gốc khi đang dịch',
    ytSize: 'Cỡ chữ',
    ytBottom: 'Vị trí từ đáy',
    ytOpacity: 'Độ đậm nền',
    ytLines: 'Số cụm phụ đề',
    viewOnly: 'Bật/tắt riêng cho từng mục',
    viewDisabled: 'Chọn trang web hỗ trợ để tùy chỉnh',

    translationGroup: 'Dịch thuật',
    appearanceGroup: 'Giao diện thẻ dịch',
    keyboardGroup: 'Phím tắt',
    privacyGroup: 'Quyền riêng tư & dữ liệu',
    settingsSearch: 'Tìm cài đặt',
    settingsEmpty: 'Không tìm thấy cài đặt',
    knownSettings: 'Từ đã biết',
    manageHistory: 'Quản lý lịch sử dịch',
    unmarkKnown: 'Bỏ đánh dấu',
    knownEmpty: 'Chưa có từ nào',
    knownError: 'Không thể cập nhật từ đã biết.',
    resetCard: 'Khôi phục thẻ mặc định',
    resetAnnotations: 'Khôi phục chú thích mặc định',
    tabSettings: 'Cài đặt',
    tabTranscript: 'Phụ đề',
    tabExport: 'NotebookLM',
    statusWaiting: 'Đang chờ phụ đề',
    statusLive: 'Đang dịch trực tiếp',
    statusTranslationError: 'Chưa dịch được. Kiểm tra kết nối hoặc thử lại.',
    statusGoogleFallback: 'Đang dùng bản dịch Google Translate',
    statusEngineSaveError: 'Không lưu được nguồn dịch. Vui lòng chọn lại.',
    colPinyin: 'Màu Pinyin',
    translationUnavailable: 'Chưa dịch được',
    statusNoMeet: 'Chưa mở Google Meet',
    statusMeetCcOff: 'Meet đang tắt phụ đề (CC)',
    btnToggleMeetCC: 'Bật phụ đề Meet',
    btnMicStart: '🎤 Nghe Mic',
    btnMicStop: '⏹ Dừng Mic',
    statusMicListening: 'Đang nghe Mic (Groq Whisper)...',
    statusMicTranscribing: 'Đang nhận dạng tiếng nói...',
    statusMicError: 'Lỗi Mic: ',
    secMicStt: 'NHẬN GIỌNG NÓI (MIC MÁY TÍNH - GROQ WHISPER)',
    lblGroqKey: 'Groq API Key',
    groqKeyHint:
      'Miễn phí tại <a href="https://console.groq.com/keys" target="_blank" rel="noreferrer">console.groq.com/keys ↗</a> · Dùng <b>whisper-large-v3-turbo</b> nghe trực tiếp từ Mic máy tính (hỗ trợ Phồn thể <code>zh-TW</code>) không cần mở Google Meet.',
    btnStartDemo: 'Bắt đầu dịch thử',
    btnTrySample: 'Dùng thử đoạn mẫu',
    lblSessionHistory: 'Chọn cuộc họp đã lưu',
    lblSearchCaptions: 'Tìm câu thoại',
    searchPlaceholder: 'Tìm câu thoại...',
    btnJumpBottom: '↓ Mới nhất',
    secPreview: 'XEM TRƯỚC',
    presetDark: 'Tối',
    presetLight: 'Sáng',
    lblSourceLang: 'Dịch từ',
    lblTargetLang: 'Dịch sang',
    lblEngine: 'Nguồn dịch',
    btnShowKey: 'Hiện',
    btnHideKey: 'Ẩn',
    btnTestKey: 'Test',
    secDisplay: 'HIỂN THỊ TRÊN GOOGLE MEET',
    lblShowBox: 'Hiện khung phụ đề (Alt+S / Ctrl+Shift+S)',
    lblHideNative: 'Ẩn phụ đề gốc của Meet',
    lblShowPinyin: 'Hiện Pinyin',
    lblShowSentenceTrans: 'Hiện bản dịch cả câu',
    lblShowInlineGloss: 'Hiện nghĩa ngắn dưới từ khó',
    lblWordLookup: 'Tra nghĩa tiếng Trung',
    lookupClick: 'Bấm',
    lookupHover: 'Di chuột',
    lookupOff: 'Tắt',
    lblOverlayPos: 'Vị trí khung phụ đề',
    btnResetPos: 'Đặt lại vị trí',
    pipTip:
      'Mẹo: Nhấn <b>Alt+W</b> / <b>Ctrl+Shift+W</b> (hoặc nút <b>⧉ Tách cửa sổ</b> trên khung phụ đề) để tách cửa sổ nổi khi chuyển tab.',
    secAdvanced: 'Cài đặt nâng cao',
    secAiModels: 'MODEL AI & NGỮ CẢNH',
    lblLiveModel: 'Model dịch chính',
    lblFallbackModel: 'Model dự phòng',
    lblMeetingContext: 'Chủ đề họp / thuật ngữ',
    contextPlaceholder: 'Chủ đề họp / từ chuyên ngành (tuỳ chọn)',
    modelQuotaHint:
      'Khuyên dùng: <b>Gemma 4 31B</b> làm model chính (30 RPM, 14.4K lượt/ngày) + <b>Gemini 3.1 Flash Lite</b> dự phòng. Luôn hiện Google Translate trước rồi AI tinh chỉnh mượt sau.',
    secSegmentation: 'NGẮT ĐOẠN & KHOẢNG CÁCH',
    lblShowSpeaker: 'Hiện tên người nói',
    lblSentencesPerBlock: 'Số câu mỗi đoạn',
    lblMinBlockUnits: 'Độ dài câu tối thiểu (chữ)',
    lblClauseGap: 'Khoảng trống sau dấu chấm, phẩy',
    secChinese: 'TIẾNG TRUNG & PINYIN',
    lblPinyinPos: 'Vị trí Pinyin',
    posAbove: 'Trên chữ',
    posBelow: 'Dưới chữ',
    lblWordGap: 'Khoảng cách cụm từ',
    lblHideFamiliar: 'Ẩn đến cấp',
    lblHideLookupFamiliar: 'Ẩn nghĩa ngắn từ quen',
    lblHighlightHigh: 'Đổi màu từ khó',
    secStyle: 'MÀU SẮC & KÍCH THƯỚC',
    colDefault: 'Màu chữ gốc',
    colHigh: 'Màu từ khó',
    colTrans: 'Màu chữ bản dịch',
    colBg: 'Màu nền khung',
    lblOpacity: 'Độ đậm nền',
    szSrc: 'Nguyên văn',
    szGloss: 'Nghĩa ngắn',
    szTrans: 'Bản dịch',
    szHeight: 'Chiều cao khung',
    btnRenameSession: 'Đổi tên',
    btnSave: 'Lưu',
    btnCancel: 'Huỷ',
    btnClear: 'Xoá',
    emptyTranscript:
      'Chưa có phụ đề nào. Bật phụ đề (CC) trên Google Meet hoặc thử đoạn mẫu ngay bên dưới.',
    emptySearch: 'Không tìm thấy câu khớp từ khoá.',
    lblNbSession: 'Phiên họp xuất',
    lblNbDest: 'Notebook mặc định',
    nbGuideTitle: 'Hướng dẫn gắn Notebook mặc định (chỉ cần làm 1 lần đầu):',
    nbGuideStep1:
      'Mở <a href="https://notebook.google.com/" target="_blank" rel="noreferrer">notebook.google.com ↗</a> rồi bấm vào 1 Notebook bạn muốn lưu biên bản họp.',
    nbGuideStep2:
      'Copy đường link trên thanh địa chỉ dán vào ô bên dưới (hoặc chọn từ danh sách tự động):',
    lblSavedNb: 'Notebook đã lưu',
    nbUrlPlaceholder: 'Dán link https://notebook.google.com/notebook/...',
    chkExportTrans: 'Kèm bản dịch (bỏ tích nếu chỉ lấy câu gốc)',
    chkExportPinyin: 'Kèm dòng Pinyin',
    chkDownloadMd: 'Đồng thời tải file .txt về máy',
    exportEmptyHint:
      'Chưa có phụ đề nào trong phiên họp này — hãy bật CC trên Meet hoặc tạo đoạn mẫu để gửi/xuất.',
    btnSendNb: 'Gửi sang Google NotebookLM',
    secManualExport: 'XUẤT FILE & TÓM TẮT',
    btnDownloadTxt: 'Tải file .txt',
    btnCopyAll: 'Copy toàn bộ',
    btnGenSummary: 'Tóm tắt cuộc họp bằng AI',
    btnCopy: 'Copy',
    btnCopied: 'Đã chép',
    btnCopyFail: 'Lỗi — Thử lại',
    btnRetry: 'Thử lại',
    btnExplain: 'Giải thích',
    cardReadings: 'Thẻ dịch',
    translateReadings: 'Dịch ở bảng bên',
    captionReadings: 'Phụ đề trực tiếp',
    hidepinyin: 'Ẩn Pinyin cho từ đã biết',
    hidehanViet: 'Ẩn Hán Việt cho từ đã biết',
    readingHighlight: 'Tô màu từ khó',
    readingOpacity: 'Độ đậm (%)',
    secWebReading: 'ĐỌC & TRA TỪ TRÊN TRANG WEB',
    cardWidth: 'Chiều rộng thẻ (px)',
    cardIconSize: 'Biểu tượng chọn (px)',
    cardChineseSize: 'Chữ Hán',
    cardVietnameseSize: 'Tiếng Việt',
    cardSystem: 'Hệ thống', cardLight: 'Sáng', cardDark: 'Tối',
    cardTheme: 'Giao diện thẻ',
    lblWebLearningEnabled: 'Bật chế độ học & đọc trên web (Reading Mode)',
    lblSentenceShortcut: 'Dịch câu khi di chuột',
    lblSentenceOff: 'Tắt',
    lblWebHoverLookup: 'Tra từ khi giữ Alt/Option + di chuột',
    lblWebSelectionLookup: 'Hiện nút tra từ / dịch khi bôi đen văn bản',
    secSiteBlacklist: 'DANH SÁCH CHẶN TRANG WEB (SITE BLACKLIST)',
    secSiteReadingModes: 'CHẾ ĐỘ ĐỌC MẶC ĐỊNH THEO TRANG',
    btnResetAllReadingModes: 'Đặt lại tất cả',
    btnResetSiteReadingMode: 'Đặt lại',
    siteReadingModesEmpty:
      'Chưa có chế độ đọc mặc định cho trang web nào. Chọn Pinyin hoặc Hán Việt ở thanh trang web phía trên để lưu.',
    lblBlacklistHost: 'Tên miền cần chặn',
    blacklistPlaceholder: 'Nhập tên miền hoặc URL (vd: example.com)',
    btnAddBlacklist: 'Chặn',
    btnRemoveBlacklist: 'Bỏ chặn',
    blacklistEmpty: 'Chưa có trang web nào bị chặn.',
    blacklistInvalid: 'Hãy nhập tên miền hoặc URL HTTP(S) hợp lệ (không hỗ trợ trang nội bộ trình duyệt).',
    secSpeech: 'PHÁT ÂM TIẾNG TRUNG',
    lblSpeechLang: 'Giọng chuẩn',
    speechLangTw: 'Đài Loan (zh-TW)',
    speechLangCn: 'Đại lục (zh-CN)',
    lblSpeechVoice: 'Giọng đọc',
    speechVoiceAuto: 'Tự động theo hệ thống',
    lblSpeechRate: 'Tốc độ đọc',
    speechVoiceMissingHint:
      'Chưa phát hiện giọng đọc tiếng Trung trên trình duyệt này; trình duyệt sẽ thử giọng mặc định khi phát âm.',
    lblPageTranslationCache: 'Lưu bộ nhớ đệm dịch trang (IndexedDB)',
    lblPageTranslationMode: 'Chế độ dịch trang',
    pageModeAutoLocal: 'Local First · Local → AI → Google',
    pageOnlineConsent: 'Cho phép tự động gửi đoạn cần dịch đến Gemini/Gemma và Google Translate theo thứ tự trên, kể cả khi chuyển dịch vụ. Bỏ chọn để thu hồi.',
    pageModeLocalOnly: 'Chỉ trên thiết bị (không gửi từ xa)',
    lblClearTranslationCache: 'Xoá bộ nhớ đệm dịch trang',
    btnClearTranslationCache: 'Xoá đệm',
    geminiVaultNotice:
      'Lưu ý bảo mật: API Key chỉ được lưu cục bộ trong <code>chrome.storage.local</code> (không phải két bảo mật phần cứng / vault) và chỉ dùng từ tiến trình nền, không bao giờ gửi xuống trang web.',
    lblTranslateSource: 'Đoạn văn tiếng Trung cần dịch',
    translateSourcePlaceholder: 'Nhập hoặc dán đoạn văn tiếng Trung (tối đa 5.000 ký tự Unicode)...',
    btnTranslateLocal: 'Dịch',
    btnTranslateRemote: 'Dịch Gemini (Từ xa)',
    translateDownloadDesc:
      'Gói ngôn ngữ Trung–Việt trên thiết bị cần được tải xuống bằng thao tác bấm nút trực tiếp.',
    btnTranslateDownload: 'Tải gói ngôn ngữ & Dịch',
    translateRemoteConsentDesc:
      'Trình dịch trên thiết bị chưa sẵn sàng. Bạn có muốn gửi đoạn văn này tới Gemini API (sử dụng API Key đã cấu hình) không?',
    btnTranslateRemoteConfirm: 'Cho phép dịch qua Gemini (Từ xa)',
    btnOpenSettings: 'Mở Cài đặt',
    lblTranslateOriginal: 'Văn bản gốc',
    lblTranslateOutput: 'Bản dịch tiếng Việt'
  },
  en: {
    siteLabel: 'Site:',
    siteUnsupported: 'Unsupported browser page',
    btnBlacklistSite: 'Blacklist',
    btnUnblacklistSite: 'Unblacklist',
    lblReadingMode: 'Reading Mode',
    readingOff: 'Off',
    readingHanViet: 'Hán Việt',
    readingBoth: 'Both',
    readingCharacters: 'By character',
    topTabLive: 'Captions',
    topTabDictionary: 'Dictionary',
    topTabTranslate: 'Translate',
    topTabVocabulary: 'Vocabulary',
    lblDictSearch: 'Search Chinese dictionary',
    dictSearchPlaceholder: 'Enter Chinese word or character (e.g. 潛力, 銀行, 行)...',
    btnDictSearch: 'Lookup',
    dictEmptyHint:
      'Enter a Chinese word (Traditional or Simplified) or choose "Open Details" from any Lookup Popup to inspect meanings, Hán Việt, and character breakdowns.',
    translatePanelTitle: 'LOCAL-FIRST PAGE TRANSLATION',
    translatePanelDesc:
      'Translate Chinese into Vietnamese using the mode and permissions in Settings.',
    vocabPanelTitle: 'PERSONAL VOCABULARY',
    vocabPanelDesc:
      'Save Chinese vocabulary with Pinyin, Hán Việt, Vietnamese definitions, captured context, and JSON/CSV import & export.',
    lblVocabSearch: 'Search saved vocabulary',
    vocabSearchPlaceholder: 'Search vocabulary (Hanzi, Pinyin, Hán Việt, meaning)...',
    btnVocabExportJson: 'Export JSON',
    btnVocabExportCsv: 'Export CSV',
    btnVocabImport: 'Import JSON/CSV',
    lblVocabCaptureUrl: 'Save source page URL when saving vocabulary (off by default)',
    quickGroup: 'General settings',
    aiGroup: 'API keys & AI models',
    generalGroup: 'Speech, shortcuts & privacy',
    viewWeb: 'Web',
    viewPanel: 'Panel',
    viewMeet: 'Meet',
    viewGroup: 'Settings by view',
    ytEnabled: 'Enable subtitles',
    ytNative: 'Hide original CC while active',
    ytSize: 'Text size',
    ytBottom: 'Bottom offset',
    ytOpacity: 'Background opacity',
    ytLines: 'Caption blocks',
    viewOnly: 'Visibility for this view only',
    viewDisabled: 'Choose an available website first',

    translationGroup: 'Translation',
    appearanceGroup: 'Translation card appearance',
    keyboardGroup: 'Keyboard Shortcuts',
    privacyGroup: 'Privacy & Data',
    settingsSearch: 'Search settings',
    settingsEmpty: 'No matching settings',
    knownSettings: 'Known Words',
    manageHistory: 'Manage translation history',
    unmarkKnown: 'Unmark',
    knownEmpty: 'No known words',
    knownError: 'Could not update known words.',
    resetCard: 'Restore card defaults',
    resetAnnotations: 'Restore annotation defaults',
    tabSettings: 'Settings',
    tabTranscript: 'Captions',
    tabExport: 'NotebookLM',
    statusWaiting: 'Waiting for captions',
    statusLive: 'Translating live',
    statusTranslationError: 'Translation unavailable. Check the connection or retry.',
    statusGoogleFallback: 'Showing Google Translate',
    statusEngineSaveError: 'Could not save the engine. Please select it again.',
    colPinyin: 'Pinyin color',
    translationUnavailable: 'Translation unavailable',
    statusNoMeet: 'Google Meet not open',
    statusMeetCcOff: 'Meet captions (CC) are off',
    btnToggleMeetCC: 'Turn on Meet CC',
    btnMicStart: '🎤 Listen Mic',
    btnMicStop: '⏹ Stop Mic',
    statusMicListening: 'Listening via Mic (Groq Whisper)...',
    statusMicTranscribing: 'Transcribing speech...',
    statusMicError: 'Mic error: ',
    secMicStt: 'SPEECH TO TEXT (COMPUTER MIC - GROQ WHISPER)',
    lblGroqKey: 'Groq API Key',
    groqKeyHint:
      'Free at <a href="https://console.groq.com/keys" target="_blank" rel="noreferrer">console.groq.com/keys ↗</a> · Uses <b>whisper-large-v3-turbo</b> to transcribe from your computer mic (supports Traditional Chinese <code>zh-TW</code>) without Google Meet.',
    btnStartDemo: 'Start demo',
    btnTrySample: 'Try sample text',
    lblSessionHistory: 'Saved meeting sessions',
    lblSearchCaptions: 'Search captions',
    searchPlaceholder: 'Search captions...',
    btnJumpBottom: '↓ Latest',
    secPreview: 'PREVIEW',
    presetDark: 'Dark',
    presetLight: 'Light',
    lblSourceLang: 'Translate from',
    lblTargetLang: 'Translate to',
    lblEngine: 'Engine',
    btnShowKey: 'Show',
    btnHideKey: 'Hide',
    btnTestKey: 'Test',
    secDisplay: 'GOOGLE MEET DISPLAY',
    lblShowBox: 'Show subtitle box (Alt+S / Ctrl+Shift+S)',
    lblHideNative: 'Hide Meet native captions',
    lblShowPinyin: 'Show Pinyin',
    lblShowSentenceTrans: 'Show full sentence translation',
    lblShowInlineGloss: 'Show short meaning under hard words',
    lblWordLookup: 'Chinese word lookup',
    lookupClick: 'Click',
    lookupHover: 'Hover',
    lookupOff: 'Off',
    lblOverlayPos: 'Subtitle box position',
    btnResetPos: 'Reset position',
    pipTip:
      'Tip: Press <b>Alt+W</b> / <b>Ctrl+Shift+W</b> (or click <b>⧉ Pop out</b> on the subtitle box) to open an always-on-top window.',
    secAdvanced: 'Advanced settings',
    secAiModels: 'AI MODELS & CONTEXT',
    lblLiveModel: 'Primary model',
    lblFallbackModel: 'Fallback model',
    lblMeetingContext: 'Meeting topic / glossary',
    contextPlaceholder: 'Meeting topic or domain glossary (optional)',
    modelQuotaHint:
      'Recommended: <b>Gemma 4 31B</b> as primary (30 RPM, 14.4K RPD) + <b>Gemini 3.1 Flash Lite</b> as fallback. Shows fast Google Translate first, then refines smoothly.',
    secSegmentation: 'SEGMENTATION & SPACING',
    lblShowSpeaker: 'Show speaker name',
    lblSentencesPerBlock: 'Sentences per block',
    lblMinBlockUnits: 'Min length before break',
    lblClauseGap: 'Gap after punctuation (. ,)',
    secChinese: 'CHINESE & PINYIN',
    lblPinyinPos: 'Pinyin position',
    posAbove: 'Above',
    posBelow: 'Below',
    lblWordGap: 'Word spacing',
    lblHideFamiliar: 'Hide through level',
    lblHideLookupFamiliar: 'Hide short meaning for familiar words',
    lblHighlightHigh: 'Highlight hard words',
    secStyle: 'COLORS & SIZES',
    colDefault: 'Source text color',
    colHigh: 'Hard word color',
    colTrans: 'Translation color',
    colBg: 'Background color',
    lblOpacity: 'Background opacity',
    szSrc: 'Source',
    szGloss: 'Short gloss',
    szTrans: 'Translation',
    szHeight: 'Box height',
    btnRenameSession: 'Rename',
    btnSave: 'Save',
    btnCancel: 'Cancel',
    btnClear: 'Clear',
    emptyTranscript:
      'No captions yet. Turn on CC in Google Meet or try a sample conversation below.',
    emptySearch: 'No captions match your search.',
    lblNbSession: 'Meeting session',
    lblNbDest: 'Default Notebook',
    nbGuideTitle: 'Set up your Default Notebook (one-time setup):',
    nbGuideStep1:
      'Open <a href="https://notebook.google.com/" target="_blank" rel="noreferrer">notebook.google.com ↗</a> and click the Notebook where you want to save meetings.',
    nbGuideStep2:
      'Copy the URL from the address bar and paste it below (or pick from the list):',
    lblSavedNb: 'Saved notebooks',
    nbUrlPlaceholder: 'Paste https://notebook.google.com/notebook/...',
    chkExportTrans: 'Include translation (uncheck for original only)',
    chkExportPinyin: 'Include Pinyin line',
    chkDownloadMd: 'Also download .txt backup file',
    exportEmptyHint:
      'No captions in this session yet — turn on Meet CC or load a sample to export.',
    btnSendNb: 'Send to Google NotebookLM',
    secManualExport: 'EXPORT & AI SUMMARY',
    btnDownloadTxt: 'Download .txt',
    btnCopyAll: 'Copy all',
    btnGenSummary: 'Summarize meeting with AI',
    btnCopy: 'Copy',
    btnCopied: 'Copied',
    btnCopyFail: 'Failed — Retry',
    btnRetry: 'Retry',
    btnExplain: 'Explain',
    cardReadings: 'Card',
    translateReadings: 'Side Panel Translate',
    captionReadings: 'Live Captions',
    hidepinyin: 'Hide familiar Pinyin',
    hidehanViet: 'Hide familiar Hán Việt',
    readingHighlight: 'Highlight difficult words',
    readingOpacity: 'Highlight opacity (%)',
    secWebReading: 'WEB READING & LOOKUP',
    cardWidth: 'Card width (px)',
    cardIconSize: 'Selection icon (px)',
    cardChineseSize: 'Chinese text',
    cardVietnameseSize: 'Vietnamese text',
    cardSystem: 'System', cardLight: 'Light', cardDark: 'Dark',
    cardTheme: 'Card theme',
    lblWebLearningEnabled: 'Enable web reading & learning (Reading Mode)',
    lblSentenceShortcut: 'Translate sentence on hover',
    lblSentenceOff: 'Off',
    lblWebHoverLookup: 'Hover Lookup (hold Alt/Option + hover)',
    lblWebSelectionLookup: 'Selection Lookup trigger on text selection',
    secSiteBlacklist: 'SITE BLACKLIST',
    secSiteReadingModes: 'PER-SITE READING MODE DEFAULTS',
    btnResetAllReadingModes: 'Reset all',
    btnResetSiteReadingMode: 'Reset',
    siteReadingModesEmpty:
      'No saved per-site Reading Mode defaults yet. Choose Pinyin or Hán Việt in the Current Site bar above to save one.',
    lblBlacklistHost: 'Hostname to blacklist',
    blacklistPlaceholder: 'Enter hostname or URL (e.g. example.com)',
    btnAddBlacklist: 'Block',
    btnRemoveBlacklist: 'Remove',
    blacklistEmpty: 'No blacklisted sites yet.',
    blacklistInvalid: 'Enter a valid HTTP(S) URL or hostname (browser-protected pages are unsupported).',
    secSpeech: 'CHINESE SPEECH',
    lblSpeechLang: 'Preferred accent',
    speechLangTw: 'Taiwan (zh-TW)',
    speechLangCn: 'Mainland (zh-CN)',
    lblSpeechVoice: 'Voice',
    speechVoiceAuto: 'System automatic',
    lblSpeechRate: 'Speech rate',
    speechVoiceMissingHint:
      'No Chinese TTS voice was detected on this device; the browser will use its default fallback when speaking.',
    lblPageTranslationCache: 'Enable page translation cache (IndexedDB)',
    lblPageTranslationMode: 'Page translation mode',
    pageModeAutoLocal: 'Local First · Local → AI → Google',
    pageOnlineConsent: 'Allow requested text to go automatically to Gemini/Gemma and Google Translate in the order above, including fallback. Uncheck to revoke.',
    pageModeLocalOnly: 'On-device only (never send remotely)',
    lblClearTranslationCache: 'Clear page translation cache',
    btnClearTranslationCache: 'Clear cache',
    geminiVaultNotice:
      'Security notice: Your API key is stored locally in <code>chrome.storage.local</code> (not a hardware-backed vault) and is only used inside the privileged background worker, never exposed to webpages.',
    lblTranslateSource: 'Chinese text to translate',
    translateSourcePlaceholder: 'Enter or paste Chinese text (up to 5,000 Unicode characters)...',
    btnTranslateLocal: 'Translate',
    btnTranslateRemote: 'Translate via Gemini (Remote)',
    translateDownloadDesc:
      'The on-device Chinese–Vietnamese language pack needs a direct button click to download.',
    btnTranslateDownload: 'Download Language Pack & Translate',
    translateRemoteConsentDesc:
      'Local Translator is not ready yet. Do you want to send this text to Gemini API (using your configured API key)?',
    btnTranslateRemoteConfirm: 'Allow Gemini Remote Fallback',
    btnOpenSettings: 'Open Settings',
    lblTranslateOriginal: 'Original text',
    lblTranslateOutput: 'Vietnamese translation'
  }
};

function t(key: string): string {
  const loc = settings?.uiLocale || 'vi';
  return UI_STRINGS[loc]?.[key] || UI_STRINGS.vi[key] || key;
}

const listEl = document.getElementById('transcript-list') as HTMLDivElement;
const badgeCountEl = document.getElementById('badge-count') as HTMLSpanElement;
const jumpBtnEl = document.getElementById('btn-jump-bottom') as HTMLButtonElement;
const summaryBoxEl = document.getElementById('summary-output') as HTMLDivElement;
const exportStatusEl = document.getElementById('export-status') as HTMLDivElement;
const exportEmptyHintEl = document.getElementById('export-empty-hint') as HTMLDivElement;
const geminiGroupEl = document.getElementById('gemini-config-group') as HTMLDivElement;
const advancedAiGroupEl = document.getElementById('advanced-ai-group') as HTMLDivElement;
const savedNotebookGroupEl = document.getElementById('saved-notebook-group') as HTMLDivElement;
const chineseSettingsGroupEl = document.getElementById('chinese-settings-group') as HTMLDivElement;
const rowShowInlineGlossEl = document.getElementById('row-show-inline-gloss') as HTMLLabelElement | null;
const previewBoxEl = document.getElementById('live-preview-box') as HTMLDivElement;
const sidepanelGloss = new InlineGlossClient();

const PREVIEW_INLINE_GLOSS: Record<string, { vi: string; en: string }> = {
  謝謝: { vi: 'cảm ơn', en: 'thank' },
  谢谢: { vi: 'cảm ơn', en: 'thank' },
  看看: { vi: 'thử xem', en: 'try' },
  吃看看: { vi: 'ăn thử xem', en: 'try eating' },
  抖音: { vi: 'Douyin', en: 'Douyin' },
  頑固: { vi: 'bướng bỉnh', en: 'stubborn' },
  顽固: { vi: 'bướng bỉnh', en: 'stubborn' },
  幾次: { vi: 'vài lần', en: 'a few times' },
  几次: { vi: 'vài lần', en: 'a few times' },
  習慣: { vi: 'quen', en: 'used to' },
  习惯: { vi: 'quen', en: 'used to' }
};

function hexToRgba(hex: string, alpha: number): string {
  const clean = hex.replace('#', '').trim();
  if (clean.length !== 6) return `rgba(15, 23, 42, ${alpha})`;
  const r = parseInt(clean.slice(0, 2), 16);
  const g = parseInt(clean.slice(2, 4), 16);
  const b = parseInt(clean.slice(4, 6), 16);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

export async function safeCopyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.focus();
      ta.select();
      const ok = document.execCommand('copy');
      ta.remove();
      return Boolean(ok);
    } catch {
      return false;
    }
  }
}

/**
 * Groups consecutive segments from the same speaker into longer, comfortable reading paragraphs
 * inside the Side Panel (while keeping floating Meet overlay concise for fast live scanning).
 */
export function groupSegmentsForReading(segments: TranscriptSegment[]): ReadingBlock[] {
  const blocks: ReadingBlock[] = [];
  const MAX_GAP_MS = 60_000;
  const MAX_CHARS = 240;
  const MAX_SEGS_PER_BLOCK = 4;

  for (const seg of segments) {
    const prev = blocks[blocks.length - 1];
    const canMerge =
      prev &&
      prev.speaker === seg.speaker &&
      seg.timestamp - prev.segments[prev.segments.length - 1].timestamp <= MAX_GAP_MS &&
      prev.segments.length < MAX_SEGS_PER_BLOCK &&
      prev.sourceText.length < MAX_CHARS;

    if (canMerge) {
      const srcHasCjk = /[\u4e00-\u9fff\u3040-\u30ff]/.test(prev.sourceText);
      const srcJoiner = srcHasCjk ? '' : ' ';
      prev.sourceText = `${prev.sourceText}${srcJoiner}${seg.sourceText}`.trim();
      const nextTrans = seg.translatedText?.trim() || '';
      if (nextTrans) {
        prev.translatedText = prev.translatedText
          ? `${prev.translatedText} ${nextTrans}`
          : nextTrans;
      }
      prev.segments.push(seg);
    } else {
      blocks.push({
        groupId: seg.id,
        speaker: seg.speaker,
        timestamp: seg.timestamp,
        sourceText: seg.sourceText,
        translatedText: seg.translatedText || '',
        segments: [seg]
      });
    }
  }

  return blocks;
}

function getViewedSession(selectorValue = selectedTranscriptSessionId): MeetingSession | null {
  if (selectorValue === 'live' || !selectorValue) {
    return activeLiveSession;
  }
  if (activeLiveSession?.id === selectorValue) {
    return activeLiveSession;
  }
  return archivedSessions.find((s) => s.id === selectorValue) || activeLiveSession;
}

async function refreshMeetStatus(): Promise<void> {
  try {
    const res = await chrome.runtime.sendMessage({ type: 'GET_MEET_STATUS' });
    if (res?.ok) {
      meetTabStatus = {
        hasMeetTab: Boolean(res.hasMeetTab),
        inRoom: Boolean(res.inRoom),
        captionDetected: Boolean(res.captionDetected),
        meetingCode: res.meetingCode || '',
        platform: res.platform === 'youtube' ? 'youtube' : 'meet'
      };
      updateLiveStatusBar();
    }
  } catch {
    // Ignore when background not ready
  }
}

function updateMicControls(): void {
  const micBtn = document.getElementById('btn-mic-listen') as HTMLButtonElement | null;
  const emptyMicBtn = document.getElementById('btn-empty-mic-listen') as HTMLButtonElement | null;
  const levelBar = document.getElementById('mic-level-bar');
  const active = micCaptureState === 'listening' || micCaptureState === 'transcribing';

  if (micBtn) {
    micBtn.textContent = active ? t('btnMicStop') : t('btnMicStart');
    micBtn.classList.toggle('mic-active', active);
  }
  if (emptyMicBtn) {
    emptyMicBtn.textContent = active ? t('btnMicStop') : t('btnMicStart');
  }
  levelBar?.classList.toggle('hidden', !active);
}

function updateLiveStatusBar(): void {
  const pairEl = document.getElementById('lbl-lang-pair');
  const statusEl = document.getElementById('lbl-live-status');
  const startBtn = document.getElementById('btn-start-meet-cc') as HTMLButtonElement | null;
  if (!settings) return;

  const isEn = settings.uiLocale === 'en';
  const srcObj = SOURCE_LANGUAGES.find((l) => l.code === settings.sourceLang);
  const tgtObj = TARGET_LANGUAGES.find((l) => l.code === settings.targetLang);
  const srcLabel = srcObj ? (isEn ? srcObj.labelEn : srcObj.labelVi) : settings.sourceLang;
  const tgtLabel = tgtObj ? (isEn ? tgtObj.labelEn : tgtObj.labelVi) : settings.targetLang;
  if (pairEl) {
    pairEl.textContent = `${srcLabel} → ${tgtLabel}`;
  }

  const segments = activeLiveSession?.segments || [];
  const latest = segments.at(-1);
  const retryBtn = document.getElementById('btn-retry-translation');
  retryBtn?.classList.toggle('hidden', !segments.some((seg) => seg.status === 'error'));
  if (statusEl) {
    if (micCaptureState === 'error' && micCaptureError) {
      statusEl.textContent = `${t('statusMicError')}${micCaptureError}`;
    } else if (micCaptureState === 'transcribing') {
      statusEl.textContent = t('statusMicTranscribing');
    } else if (micCaptureState === 'listening') {
      statusEl.textContent = t('statusMicListening');
    } else if (latest?.status === 'error') {
      statusEl.textContent = t('statusTranslationError');
    } else if (settings.translationMode !== 'google_free' && latest?.status === 'done' &&
               latest.engine === 'google_fast') {
      statusEl.textContent = t('statusGoogleFallback');
    } else if (meetTabStatus.captionDetected || segments.length) {
      statusEl.textContent = t('statusLive');
    } else if (meetTabStatus.inRoom) {
      statusEl.textContent =
        meetTabStatus.platform === 'youtube'
          ? isEn
            ? 'YouTube captions (CC) are off'
            : 'Chưa bật phụ đề (CC) trên YouTube'
          : t('statusMeetCcOff');
    } else if (!meetTabStatus.hasMeetTab) {
      statusEl.textContent = t('statusNoMeet');
    } else {
      statusEl.textContent = t('statusWaiting');
    }
  }

  if (startBtn) {
    if (meetTabStatus.hasMeetTab) {
      startBtn.textContent =
        meetTabStatus.platform === 'youtube'
          ? isEn
            ? 'Turn on YouTube CC'
            : 'Bật phụ đề YouTube'
          : t('btnToggleMeetCC');
    } else {
      startBtn.textContent = t('btnStartDemo');
    }
  }
  updateMicControls();
}

function readingModeLabel(mode: ReadingMode): string {
  if (mode === 'off') return t('readingOff');
  const base = mode.startsWith('both') ? t('readingBoth')
    : mode.startsWith('han_viet') ? t('readingHanViet') : 'Pinyin';
  return mode.endsWith('_char') ? base + ' · ' + t('readingCharacters') : base;
}

function renderCurrentSiteBar(): void {
  const hostEl = document.getElementById('current-site-host');
  const blacklistBtn = document.getElementById('btn-site-blacklist') as HTMLButtonElement | null;
  const modeBtns = Array.from(document.querySelectorAll<HTMLButtonElement>('.site-mode-btn'));
  const isEn = settings?.uiLocale === 'en';

  const siteOnly = document.querySelector<HTMLInputElement>('#local-only-site');
  const label = document.getElementById('local-only-site-label');
  const host = activeSiteState.hostname;
  if (siteOnly && label) {
    siteOnly.disabled = !host || !activeSiteState.supported;
    siteOnly.checked = !!host && !!settings?.localOnlySites?.includes(host);
    label.textContent = (isEn ? 'Local Only · ' : 'Chỉ trên thiết bị · ') + (host || '—');
  }
  if (hostEl) {
    hostEl.textContent = activeSiteState.supported && activeSiteState.hostname
      ? activeSiteState.hostname
      : t('siteUnsupported');
    hostEl.classList.toggle('unsupported', !activeSiteState.supported);
  }

  if (blacklistBtn) {
    blacklistBtn.disabled = !activeSiteState.supported;
    blacklistBtn.setAttribute('aria-pressed', String(activeSiteState.blacklisted));
    blacklistBtn.textContent = activeSiteState.blacklisted
      ? t('btnUnblacklistSite')
      : t('btnBlacklistSite');
    blacklistBtn.title = activeSiteState.blacklisted
      ? (isEn ? 'Remove site from blacklist' : 'Bỏ chặn trang web này')
      : (isEn ? 'Disable web lookup & Reading Mode on this site' : 'Tắt tra từ & chế độ đọc trên trang này');
  }

  const disableModes = !activeSiteState.supported || activeSiteState.blacklisted;
  if (settings && readingView === 'web') renderView(settings);
  const effectiveMode: ReadingMode = disableModes ? 'off' : activeSiteState.readingMode;
  const modeLabel = document.getElementById('current-reading-mode')!;
  modeLabel.textContent = readingModeLabel(effectiveMode);
  modeLabel.classList.toggle('active', effectiveMode !== 'off');
  for (const btn of modeBtns) {
    const mode = btn.dataset.readingMode as ReadingMode | undefined;
    const grouping = btn.id === 'site-character-mode';
    const isActive = grouping ? effectiveMode.endsWith('_char') : mode === effectiveMode.replace(/_char$/, '');
    btn.hidden = !grouping && isActive;
    btn.disabled = disableModes || (grouping && effectiveMode === 'off');
    btn.classList.toggle('active', isActive);
    btn.setAttribute('aria-pressed', String(isActive));
  }
}

async function refreshActiveSiteState(): Promise<void> {
  try {
    const res = await chrome.runtime.sendMessage({ type: 'GET_ACTIVE_SITE_STATE' });
    if (res?.ok) {
      activeSiteState = {
        hostname: res.hostname ?? null,
        url: res.url ?? '',
        supported: Boolean(res.supported),
        readingMode: res.readingMode ?? 'off',
        blacklisted: Boolean(res.blacklisted)
      };
      renderCurrentSiteBar();
    }
  } catch {
    // Ignore when background not ready
  }
}

function setupCurrentSiteBar(): void {
  const modeBtns = Array.from(document.querySelectorAll<HTMLButtonElement>('.site-mode-btn'));
  modeBtns.forEach((btn) => {
    btn.addEventListener('click', async () => {
      if (!activeSiteState.supported || !activeSiteState.hostname || activeSiteState.blacklisted) {
        return;
      }
      const activeHost = activeSiteState.hostname;
      const current = activeSiteState.readingMode;
      const grouping = btn.id === 'site-character-mode';
      const base = grouping ? current.replace(/_char$/, '') : btn.dataset.readingMode;
      const characters = grouping !== current.endsWith('_char');
      const candidate = characters && base !== 'off' ? base + '_char' : base;
      const mode = isActiveReadingMode(candidate) ? candidate : 'off';
      const res = await chrome.runtime
        .sendMessage({
          type: 'SET_SITE_READING_MODE',
          hostname: activeHost,
          mode
        })
        .catch(() => null);
      if (res?.ok) {
        const nextMode: ReadingMode = res.readingMode ?? mode;
        activeSiteState = {
          ...activeSiteState,
          readingMode: nextMode,
          blacklisted: Boolean(res.blacklisted)
        };
        if (settings) {
          const nextModes = { ...(settings.siteReadingModes || {}) };
          if (nextMode === 'off') {
            delete nextModes[activeHost];
          } else {
            nextModes[activeHost] = nextMode;
          }
          settings = { ...settings, siteReadingModes: nextModes };
          renderSiteReadingModes(settings);
        }
        const menu = btn.closest('details')!;
        if (menu.open) {
          menu.open = false;
          menu.querySelector('summary')?.focus();
        }
        renderCurrentSiteBar();
      }
    });
  });

  document.getElementById('btn-site-blacklist')?.addEventListener('click', async () => {
    if (!activeSiteState.supported || !activeSiteState.hostname) return;
    const nextBlacklisted = !activeSiteState.blacklisted;
    const res = await chrome.runtime
      .sendMessage({
        type: 'SET_SITE_BLACKLIST',
        hostname: activeSiteState.hostname,
        blacklisted: nextBlacklisted
      })
      .catch(() => null);
    if (res?.ok) {
      activeSiteState = {
        ...activeSiteState,
        blacklisted: Boolean(res.blacklisted),
        readingMode: res.readingMode ?? (nextBlacklisted ? 'off' : activeSiteState.readingMode)
      };
      renderCurrentSiteBar();
    }
  });
}

function switchTopTab(target: TopTabId, closeCaptionLookup?: () => void): void {
  activeTopTab = target;
  if (target === 'settings') refreshTranslationCacheStats().catch(() => {});
  if (target !== 'live') closeCaptionLookup?.();
  if (target === 'vocabulary') {
    refreshVocabularyList().catch(() => {});
  }

  const topTabs = Array.from(document.querySelectorAll<HTMLButtonElement>('.top-tab'));
  const topPanels = Array.from(document.querySelectorAll<HTMLElement>('.top-panel'));

  topTabs.forEach((btn) => {
    const isActive = btn.dataset.topTab === target;
    btn.classList.toggle('active', isActive);
    btn.setAttribute('aria-selected', String(isActive));
    btn.tabIndex = isActive ? 0 : -1;
  });

  topPanels.forEach((panel) => {
    const isActive = panel.id === `top-panel-${target}`;
    panel.classList.toggle('active', isActive);
    panel.hidden = !isActive;
  });
}

function wireTablistKeyboardNav(
  buttons: HTMLButtonElement[],
  onActivate: (btn: HTMLButtonElement) => void
): void {
  buttons.forEach((btn, idx) => {
    btn.addEventListener('keydown', (e) => {
      let nextIdx = -1;
      if (e.key === 'ArrowRight') nextIdx = (idx + 1) % buttons.length;
      else if (e.key === 'ArrowLeft') nextIdx = (idx - 1 + buttons.length) % buttons.length;
      else if (e.key === 'Home') nextIdx = 0;
      else if (e.key === 'End') nextIdx = buttons.length - 1;
      if (nextIdx >= 0) {
        e.preventDefault();
        const nextBtn = buttons[nextIdx];
        onActivate(nextBtn);
        nextBtn.focus();
      }
    });
  });
}

function renderDictionaryState(state: DictionaryDetailsViewData): void {
  lastDictionaryState = state;
  const container = document.getElementById('dict-details-container');
  const noticeEl = document.getElementById('dict-speech-notice');
  if (!container) return;
  renderDictionaryDetailsView(container, state, {
    getSettings: () => settings || DEFAULT_SETTINGS,
    noticeEl,
    onSelectQuery: (nextQuery) => {
      const inp = document.getElementById('inp-dict-search') as HTMLInputElement | null;
      if (inp) inp.value = nextQuery;
      performDictionarySearch(nextQuery).catch(() => {});
    },
    onTranslateSenses: async (word, pinyin) => {
      const res = await chrome.runtime.sendMessage({
        type: 'TRANSLATE_DICTIONARY_SENSES',
        word,
        pinyin
      });
      if (!res?.ok || !Array.isArray(res.senses)) {
        throw new Error(res?.error || 'Dictionary translation unavailable');
      }
      return res.senses as string[];
    }
  });
}

async function performDictionarySearch(
  rawQuery: string,
  preferredPinyin?: string
): Promise<void> {
  const query = (rawQuery || '').trim();
  const reqId = ++dictRequestId;
  if (!query) {
    renderDictionaryState({ query: '', entry: undefined, characters: [] });
    return;
  }

  const res = await chrome.runtime
    .sendMessage({ type: 'LOOKUP_DICTIONARY_DETAILS', query })
    .catch(() => null);
  if (reqId !== dictRequestId) return;

  if (res?.ok) {
    renderDictionaryState({
      query: res.query ?? query,
      entry: res.entry,
      characters: Array.isArray(res.characters) ? res.characters : [],
      suggestions: Array.isArray(res.suggestions) ? res.suggestions : [],
      preferredPinyin
    });
  } else {
    renderDictionaryState({ query, entry: undefined, characters: [] });
  }
}

function openDictionaryDetailsInPanel(
  details: { word: string; entry?: DictionaryEntry; pinyin?: string },
  closeCaptionLookup?: () => void
): void {
  switchTopTab('dictionary', closeCaptionLookup);
  const inp = document.getElementById('inp-dict-search') as HTMLInputElement | null;
  if (inp) inp.value = details.word;

  if (details.entry && details.entry.characters?.length) {
    dictRequestId += 1;
    renderDictionaryState({
      query: details.word,
      entry: details.entry,
      characters: details.entry.characters,
      suggestions: details.entry.alternatives ?? [],
      preferredPinyin: details.pinyin
    });
    return;
  }

  if (details.entry) {
    renderDictionaryState({
      query: details.word,
      entry: details.entry,
      characters: details.entry.characters ?? [],
      suggestions: details.entry.alternatives ?? [],
      preferredPinyin: details.pinyin
    });
  }
  performDictionarySearch(details.word, details.pinyin).catch(() => {});
}

function setupDictionaryTab(): void {
  const form = document.getElementById('dict-search-form');
  const inp = document.getElementById('inp-dict-search') as HTMLInputElement | null;
  form?.addEventListener('submit', (e) => {
    e.preventDefault();
    performDictionarySearch(inp?.value || '').catch(() => {});
  });
}

function renderVocabularyTabState(closeCaptionLookup: (() => void) | undefined = closeActiveCaptionLookup): void {
  const listContainer = document.getElementById('vocab-list');
  const badgeEl = document.getElementById('vocab-count-badge');
  const noticeEl = document.getElementById('vocab-status-notice');
  const previewEl = document.getElementById('vocab-import-preview');
  const chkUrl = document.getElementById('chk-vocab-capture-url') as HTMLInputElement | null;
  const en = settings?.uiLocale === 'en';

  if (chkUrl) {
    chkUrl.checked = Boolean(settings?.vocabCaptureSourceUrl);
  }

  const filtered = vocabSearchQuery.trim()
    ? vocabItems.filter((item) => matchesVocabularyQuery(item, vocabSearchQuery))
    : vocabItems;

  if (badgeEl) {
    badgeEl.textContent = vocabSearchQuery.trim()
      ? `${filtered.length}/${vocabItems.length}`
      : String(vocabItems.length);
  }

  if (listContainer) {
    renderVocabularyList(listContainer, filtered, vocabItems.length, vocabSearchQuery, {
      getSettings: () => settings || DEFAULT_SETTINGS,
      noticeEl,
      onRemove: (id) => {
        removeVocabularyEntry(id).catch(() => {});
      },
      onOpenDetails: (item) => {
        openDictionaryDetailsInPanel(
          { word: item.word, pinyin: item.pinyin || undefined },
          closeCaptionLookup
        );
      }
    });
  }

  if (previewEl) {
    renderVocabularyImportPreview(
      previewEl,
      pendingVocabImport?.preview ?? null,
      pendingVocabImport?.filename ?? '',
      en,
      {
        onConfirm: () => {
          confirmVocabularyImport().catch(() => {});
        },
        onCancel: () => {
          pendingVocabImport = null;
          const fileInp = document.getElementById('inp-vocab-import-file') as HTMLInputElement | null;
          if (fileInp) fileInp.value = '';
          renderVocabularyTabState(closeCaptionLookup);
        }
      }
    );
  }
}

async function refreshVocabularyList(): Promise<void> {
  const res = await chrome.runtime.sendMessage({ type: 'VOCABULARY_LIST' }).catch(() => null);
  if (res?.ok && Array.isArray(res.items)) {
    vocabItems = res.items as VocabularyItem[];
    if (pendingVocabImport) {
      pendingVocabImport.preview = parseAndValidateVocabularyImport(
        pendingVocabImport.content,
        pendingVocabImport.format,
        vocabItems
      );
    }
    renderVocabularyTabState();
  }
}

async function removeVocabularyEntry(id: string): Promise<void> {
  const res = await chrome.runtime
    .sendMessage({ type: 'VOCABULARY_REMOVE', id })
    .catch(() => null);
  if (res?.ok && res.removed) {
    vocabItems = vocabItems.filter((item) => item.id !== id);
    renderVocabularyTabState();
  }
}

async function exportVocabularyFile(format: 'json' | 'csv'): Promise<void> {
  const noticeEl = document.getElementById('vocab-status-notice');
  const en = settings?.uiLocale === 'en';
  const res = await chrome.runtime
    .sendMessage({ type: 'VOCABULARY_EXPORT', format })
    .catch(() => null);
  if (!res?.ok || typeof res.content !== 'string') {
    showVocabularyNotice(
      noticeEl,
      en ? 'Could not export vocabulary right now.' : 'Không thể xuất sổ từ vựng lúc này.',
      'warn'
    );
    return;
  }

  const filename =
    typeof res.filename === 'string' && res.filename
      ? res.filename
      : `vocabulary.${format}`;
  if (format === 'csv') {
    downloadBlobFile(filename, `\uFEFF${res.content}`, 'text/csv;charset=utf-8');
  } else {
    downloadBlobFile(filename, res.content, 'application/json;charset=utf-8');
  }

  const count = Number(res.itemCount ?? vocabItems.length);
  showVocabularyNotice(
    noticeEl,
    en
      ? `Exported ${count} item(s) to ${filename}.`
      : `Đã xuất ${count} từ ra tệp ${filename}.`,
    'info'
  );
}

async function confirmVocabularyImport(): Promise<void> {
  if (!pendingVocabImport) return;
  const noticeEl = document.getElementById('vocab-status-notice');
  const en = settings?.uiLocale === 'en';
  const { format, content } = pendingVocabImport;
  const res = await chrome.runtime
    .sendMessage({ type: 'VOCABULARY_IMPORT', format, content })
    .catch(() => null);

  pendingVocabImport = null;
  const fileInp = document.getElementById('inp-vocab-import-file') as HTMLInputElement | null;
  if (fileInp) fileInp.value = '';

  if (!res?.ok) {
    renderVocabularyTabState();
    showVocabularyNotice(
      noticeEl,
      String(res?.error || (en ? 'Import failed.' : 'Nhập dữ liệu thất bại.')),
      'warn'
    );
    return;
  }

  await refreshVocabularyList();
  const added = Number(res.addedCount ?? 0);
  const dupes = Number(res.duplicateCount ?? 0);
  const errs = Number(res.errorCount ?? 0);
  showVocabularyNotice(
    noticeEl,
    en
      ? `Imported ${added} item(s), skipped ${dupes} duplicate(s), ${errs} invalid row(s).`
      : `Đã nhập ${added} từ, bỏ qua ${dupes} từ trùng, ${errs} dòng lỗi.`,
    errs > 0 ? 'warn' : 'info'
  );
}

function setupVocabularyTab(closeCaptionLookup: () => void): void {
  const searchInp = document.getElementById('inp-vocab-search') as HTMLInputElement | null;
  const exportJsonBtn = document.getElementById('btn-vocab-export-json');
  const exportCsvBtn = document.getElementById('btn-vocab-export-csv');
  const importChooseBtn = document.getElementById('btn-vocab-import-choose');
  const importFileInp = document.getElementById('inp-vocab-import-file') as HTMLInputElement | null;
  const chkCaptureUrl = document.getElementById('chk-vocab-capture-url') as HTMLInputElement | null;
  const noticeEl = document.getElementById('vocab-status-notice');

  searchInp?.addEventListener('input', () => {
    vocabSearchQuery = searchInp.value || '';
    renderVocabularyTabState(closeCaptionLookup);
  });

  exportJsonBtn?.addEventListener('click', () => {
    exportVocabularyFile('json').catch(() => {});
  });
  exportCsvBtn?.addEventListener('click', () => {
    exportVocabularyFile('csv').catch(() => {});
  });

  importChooseBtn?.addEventListener('click', () => {
    importFileInp?.click();
  });

  importFileInp?.addEventListener('change', async () => {
    const file = importFileInp.files?.[0];
    if (!file) return;
    const en = settings?.uiLocale === 'en';
    try {
      const content = await file.text();
      const format = detectVocabularyImportFormat(file.name, content);
      const preview = parseAndValidateVocabularyImport(content, format, vocabItems);
      pendingVocabImport = {
        format,
        content,
        filename: file.name,
        preview
      };
      showVocabularyNotice(noticeEl, '');
      renderVocabularyTabState(closeCaptionLookup);
    } catch {
      pendingVocabImport = null;
      showVocabularyNotice(
        noticeEl,
        en ? 'Could not read the selected file.' : 'Không thể đọc tệp đã chọn.',
        'warn'
      );
      renderVocabularyTabState(closeCaptionLookup);
    }
  });

  chkCaptureUrl?.addEventListener('change', async () => {
    const next = await saveSettings({ vocabCaptureSourceUrl: chkCaptureUrl.checked });
    settings = next;
  });

  renderVocabularyTabState(closeCaptionLookup);
}

async function initSidePanel(): Promise<void> {
  settings = await getSettings();
  void captionReadings.refresh(settings.readingAppearance, () => renderTranscript(true));
  applyUiLocale(settings.uiLocale || 'vi');
  populateLanguageDropdowns(settings);
  populateSettingsForm(settings);
  renderCurrentSiteBar();
  renderLivePreview();
  const captionLookup = new CaptionLookup(listEl, document.body, () => settings);
  const closeLookup = () => captionLookup.close();
  closeActiveCaptionLookup = closeLookup;
  micController = new MicGroqController({
    getSettings: () => settings,
    onStateChange: (state, detail) => {
      micCaptureState = state;
      micCaptureError = state === 'error' ? (detail || '') : '';
      updateLiveStatusBar();
    },
    onLevel: (level) => {
      const fill = document.getElementById('mic-level-fill');
      if (fill) fill.style.width = `${Math.round(level * 100)}%`;
    },
    onTranscript: (text) => {
      const isEn = settings?.uiLocale === 'en';
      micSeq += 1;
      chrome.runtime
        .sendMessage({
          type: 'CAPTION_SEGMENT_UPSERT',
          segment: {
            id: `mic-${Date.now()}-${micSeq}`,
            meetingCode: 'mic-session',
            speaker: isEn ? 'Speaker' : 'Giảng viên',
            sourceText: text,
            isFinal: true,
            timestamp: Date.now()
          }
        })
        .catch(() => {});
    },
    onPermissionNeeded: () => {
      chrome.tabs
        .create({ url: chrome.runtime.getURL('mic-permission.html'), active: true })
        .catch(() => {});
    }
  });
  window.addEventListener('pagehide', () => micController?.stop());
  setupCurrentSiteBar();
  setupTopTabs(closeLookup);
  setupTabs(closeLookup);
  setupDictionaryTab();
  translateController = new TranslateTabController({
    getSettings: () => settings || DEFAULT_SETTINGS,
    copyText: safeCopyText,
    onActivateTranslateTab: () => switchTopTab('translate', closeLookup),
    onOpenSettings: () => {
      switchTopTab('settings', closeLookup);
      const search = document.querySelector<HTMLInputElement>('#settings-search')!;
      search.value = '';
      search.dispatchEvent(new Event('input'));
      const mode = document.getElementById('sel-page-translation-mode')!;
      mode.closest('details')!.open = true;
      mode.focus();
    }
  });
  setupVocabularyTab(closeLookup);
  setupTranscriptActions();
  setupExportActions();
  setupSettingsSearch();
  setupPreferenceActions();
  setupSettingsActions();

  refreshVocabularyList().catch(() => {});

  const pendingDetails = await consumePendingDictionaryDetails().catch(() => null);
  if (pendingDetails?.word) {
    openDictionaryDetailsInPanel(pendingDetails, closeLookup);
  }

  const pendingTranslation = await consumePendingPageTranslation().catch(() => null);
  if (pendingTranslation?.text) {
    await translateController.loadPendingTranslation(pendingTranslation);
  }

  refreshActiveSiteState().catch(() => {});
  chrome.tabs?.onActivated?.addListener(() => {
    refreshActiveSiteState().catch(() => {});
  });
  chrome.tabs?.onUpdated?.addListener((_tabId, changeInfo, tab) => {
    if (tab?.active && (changeInfo.url || changeInfo.status === 'complete')) {
      refreshActiveSiteState().catch(() => {});
    }
  });

  const res = await chrome.runtime.sendMessage({ type: 'GET_SESSION_STATE' });
  if (res?.ok) {
    activeLiveSession = res.session || null;
    archivedSessions = Array.isArray(res.archive) ? res.archive : [];
    populateSessionSelectors();
    renderAll();
  }

  refreshMeetStatus().catch(() => {});
  setInterval(() => refreshMeetStatus().catch(() => {}), 5000);

  onSettingsChanged((next) => {
    void captionReadings.refresh(next.readingAppearance, () => renderTranscript(true));
    const localeChanged = next.uiLocale !== settings.uiLocale;
    captionLookup.close();
    settings = next;
    if (activeSiteState.supported && activeSiteState.hostname) {
      activeSiteState = {
        ...activeSiteState,
        readingMode: getReadingModeForHost(next, activeSiteState.hostname),
        blacklisted: isHostBlacklisted(next, activeSiteState.hostname)
      };
    }
    if (localeChanged) {
      applyUiLocale(next.uiLocale || 'vi');
      populateLanguageDropdowns(next);
      populateSessionSelectors();
      if (lastDictionaryState) renderDictionaryState(lastDictionaryState);
      translateController?.applyLocale(next.uiLocale || 'vi');
    }
    renderVocabularyTabState(closeLookup);
    renderCurrentSiteBar();
    populateSettingsForm(next);
    translateController?.syncSettingsState();
    updateLiveStatusBar();
    renderLivePreview();
    renderTranscript(true);
  });

  chrome.runtime.onMessage.addListener((msg: RuntimeMessage, _sender, sendResponse) => {
    if (msg.type === 'AI_KEY_STATUS') {
      for (const [id, state] of keyActivity) {
        if (!state.until) keyActivity.delete(id);
      }
      keyActivity.set(msg.keyId, msg);
      updateKeyActivity();
      if (msg.until) setTimeout(updateKeyActivity, Math.max(0, msg.until - Date.now()));
      return;
    }
    if (msg.type === 'SIDEPANEL_LOCAL_TRANSLATE' && translateController) {
      translateController
        .handleBackgroundLocalTranslate(
          msg.requestId,
          msg.text,
          msg.sourceLanguage,
          msg.targetLanguage
        )
        .then(sendResponse)
        .catch(() => sendResponse(undefined));
      return true;
    }
    if (
      (msg.type === 'SIDEPANEL_CANCEL_PAGE_TRANSLATION' || msg.type === 'CANCEL_PAGE_TRANSLATION') &&
      translateController
    ) {
      translateController.cancelBackgroundLocalTranslate(msg.requestId);
      return false;
    }
    if (msg.type === 'SIDEPANEL_CHECK_TRANSLATOR' && translateController) {
      translateController
        .handleBackgroundLocalCheck(msg.sourceLanguage, msg.targetLanguage)
        .then(sendResponse)
        .catch(() => sendResponse(undefined));
      return true;
    }
    if (msg.type === 'PAGE_TRANSLATION_REQUESTED') {
      setPendingPageTranslation(null).catch(() => {});
      translateController?.loadPendingTranslation(msg.payload).catch(() => {});
      return false;
    }
    if (msg.type === 'SEGMENT_TRANSLATED') {
      if (!activeLiveSession) {
        activeLiveSession = {
          id: `${msg.segment.meetingCode}-${Date.now()}`,
          meetingCode: msg.segment.meetingCode,
          title: `Meeting ${msg.segment.meetingCode}`,
          startedAt: Date.now(),
          updatedAt: Date.now(),
          segments: [msg.segment]
        };
      } else {
        const idx = activeLiveSession.segments.findIndex((s) => s.id === msg.segment.id);
        if (idx >= 0) {
          activeLiveSession.segments[idx] = msg.segment;
        } else {
          activeLiveSession.segments.push(msg.segment);
        }
      }
      populateSessionSelectors();
      if (selectedTranscriptSessionId === 'live') {
        renderTranscript(false);
      }
      updateHeaderMeta();
      updateLiveStatusBar();
      updateExportButtonsState();
    } else if (msg.type === 'SESSION_UPDATED') {
      activeLiveSession = msg.session;
      chrome.runtime
        .sendMessage({ type: 'GET_SESSION_ARCHIVE' })
        .then((r) => {
          if (Array.isArray(r?.archive)) archivedSessions = r.archive;
          populateSessionSelectors();
          renderAll();
        })
        .catch(() => renderAll());
    } else if (msg.type === 'SITE_STATE_UPDATED') {
      if (activeSiteState.hostname === msg.hostname) {
        activeSiteState = {
          ...activeSiteState,
          readingMode: msg.readingMode,
          blacklisted: msg.blacklisted
        };
        renderCurrentSiteBar();
      }
    } else if (msg.type === 'DICTIONARY_DETAILS_REQUESTED') {
      setPendingDictionaryDetails(null).catch(() => {});
      openDictionaryDetailsInPanel(msg.details, closeLookup);
    } else if (msg.type === 'DICTIONARY_DETAILS_OPENED') {
      setPendingDictionaryDetails(null).catch(() => {});
      openDictionaryDetailsInPanel(msg, closeLookup);
    } else if (msg.type === 'VOCABULARY_UPDATED') {
      refreshVocabularyList().catch(() => {});
    }
  });
}

function applyUiLocale(locale: UiLocale): void {
  document.documentElement.lang = locale;
  const dict = UI_STRINGS[locale] || UI_STRINGS.vi;
  const langBtn = document.getElementById('btn-ui-lang');
  if (langBtn) langBtn.textContent = locale.toUpperCase();

  document.querySelectorAll<HTMLElement>('[data-i18n]').forEach((el) => {
    const key = el.dataset.i18n;
    if (key && dict[key]) {
      if (key === 'pipTip' || key === 'modelQuotaHint' || key === 'nbGuideStep1' || key === 'groqKeyHint' || key === 'geminiVaultNotice') {
        el.innerHTML = dict[key];
      } else {
        el.textContent = dict[key];
      }
    }
  });

  const settingsSearch = document.querySelector<HTMLInputElement>('#settings-search')!;
  settingsSearch.placeholder = dict.settingsSearch;
  settingsSearch.setAttribute('aria-label', dict.settingsSearch);
  if (document.querySelector<HTMLDetailsElement>('#known-settings')?.open) void renderKnownSettings();
  settingsSearch.dispatchEvent(new Event('input'));

  const searchInp = document.getElementById('search-input') as HTMLInputElement | null;
  if (searchInp) searchInp.placeholder = dict.searchPlaceholder;

  const dictSearchInp = document.getElementById('inp-dict-search') as HTMLInputElement | null;
  if (dictSearchInp && dict.dictSearchPlaceholder) {
    dictSearchInp.placeholder = dict.dictSearchPlaceholder;
  }

  const translateSrcInp = document.getElementById('inp-translate-source') as HTMLTextAreaElement | null;
  if (translateSrcInp && dict.translateSourcePlaceholder) {
    translateSrcInp.placeholder = dict.translateSourcePlaceholder;
  }

  const vocabSearchInp = document.getElementById('inp-vocab-search') as HTMLInputElement | null;
  if (vocabSearchInp && dict.vocabSearchPlaceholder) {
    vocabSearchInp.placeholder = dict.vocabSearchPlaceholder;
  }

  const ctxInp = document.getElementById('inp-meeting-context') as HTMLInputElement | null;
  if (ctxInp) ctxInp.placeholder = dict.contextPlaceholder;

  const nbUrlInp = document.getElementById('inp-default-notebook-url') as HTMLInputElement | null;
  if (nbUrlInp) nbUrlInp.placeholder = dict.nbUrlPlaceholder;

  const blacklistInp = document.getElementById('inp-blacklist-host') as HTMLInputElement | null;
  if (blacklistInp && dict.blacklistPlaceholder) {
    blacklistInp.placeholder = dict.blacklistPlaceholder;
  }

  const sentSel = document.getElementById('sel-sentences-per-block') as HTMLSelectElement | null;
  if (sentSel) {
    const isEn = locale === 'en';
    const labels = isEn
      ? ['1 sentence', '2 sentences (Balanced)', '3 sentences', '4 sentences']
      : ['1 câu', '2 câu (Hợp lý)', '3 câu', '4 câu'];
    Array.from(sentSel.options).forEach((opt, i) => {
      if (labels[i]) opt.textContent = labels[i];
    });
  }

  const cacheStatusEl = document.getElementById('translation-cache-status');
  if (cacheStatusEl && document.getElementById('top-panel-settings')?.classList.contains('active')) {
    refreshTranslationCacheStats().catch(() => {});
  }
  updateLiveStatusBar();
  renderCurrentSiteBar();
  if (settings) {
    populateSpeechVoiceOptions(settings);
    renderSiteReadingModes(settings);
    renderSiteBlacklist(settings);
  }
}

function populateLanguageDropdowns(s: ExtensionSettings): void {
  const isEn = s.uiLocale === 'en';
  const srcSel = document.getElementById('sel-source-lang') as HTMLSelectElement;
  const tgtSel = document.getElementById('sel-target-lang') as HTMLSelectElement;

  srcSel.innerHTML = '';
  for (const lang of SOURCE_LANGUAGES) {
    const opt = document.createElement('option');
    opt.value = lang.code;
    opt.textContent = isEn ? lang.labelEn : lang.labelVi;
    srcSel.appendChild(opt);
  }
  srcSel.value = s.sourceLang || 'zh-TW';

  tgtSel.innerHTML = '';
  for (const lang of TARGET_LANGUAGES) {
    const opt = document.createElement('option');
    opt.value = lang.code;
    opt.textContent = isEn ? lang.labelEn : lang.labelVi;
    tgtSel.appendChild(opt);
  }
  tgtSel.value = s.targetLang || 'vi';
}

function resolveSessionTitleMap(): Map<string, string> {
  return computeChronologicalSessionTitles(activeLiveSession, archivedSessions);
}

function getSessionDisplayTitle(s: MeetingSession, titleMap?: Map<string, string>): string {
  const map = titleMap || resolveSessionTitleMap();
  const key = s.id || `${s.meetingCode}-${s.startedAt}`;
  return (
    map.get(key) ||
    s.title?.trim() ||
    `${formatLocalDateYYYYMMDD(s.startedAt)} ${formatLocalTimeHHMM(s.startedAt)} #1`
  );
}

function populateSessionSelectors(): void {
  const histSel = document.getElementById('sel-session-history') as HTMLSelectElement;
  const expSel = document.getElementById('sel-export-session') as HTMLSelectElement;
  const prevHistVal = histSel.value || 'live';
  const prevExpVal = expSel.value || 'live';
  const isEn = settings?.uiLocale === 'en';
  const titleMap = resolveSessionTitleMap();

  const buildOpts = (sel: HTMLSelectElement, keepVal: string) => {
    sel.innerHTML = '';
    const liveCount = activeLiveSession?.segments.length || 0;
    const now = Date.now();
    const liveTitle = activeLiveSession
      ? getSessionDisplayTitle(activeLiveSession, titleMap)
      : `${formatLocalDateYYYYMMDD(now)} ${formatLocalTimeHHMM(now)} #1`;
    const liveOpt = document.createElement('option');
    liveOpt.value = 'live';
    liveOpt.textContent = isEn
      ? `${liveTitle} (${liveCount} lines)`
      : `${liveTitle} (${liveCount} câu)`;
    sel.appendChild(liveOpt);

    for (const s of archivedSessions) {
      if (activeLiveSession && s.id === activeLiveSession.id) continue;
      const opt = document.createElement('option');
      opt.value = s.id || s.meetingCode;
      const title = getSessionDisplayTitle(s, titleMap);
      opt.textContent = isEn
        ? `${title} (${s.segments.length} lines)`
        : `${title} (${s.segments.length} câu)`;
      sel.appendChild(opt);
    }

    if (Array.from(sel.options).some((o) => o.value === keepVal)) {
      sel.value = keepVal;
    }
  };

  buildOpts(histSel, prevHistVal);
  buildOpts(expSel, prevExpVal);
  updateExportButtonsState();
}

function setupTopTabs(closeCaptionLookup: () => void): void {
  const topTabs = Array.from(document.querySelectorAll<HTMLButtonElement>('.top-tab'));
  topTabs.forEach((btn) => {
    btn.addEventListener('click', () => {
      const target = (btn.dataset.topTab as TopTabId) || 'live';
      switchTopTab(target, closeCaptionLookup);
    });
  });
  wireTablistKeyboardNav(topTabs, (nextBtn) => {
    const target = (nextBtn.dataset.topTab as TopTabId) || 'live';
    switchTopTab(target, closeCaptionLookup);
  });
}

function setupTabs(closeCaptionLookup: () => void): void {
  const tabBtns = Array.from(document.querySelectorAll<HTMLButtonElement>('.tab'));
  const panels = Array.from(document.querySelectorAll<HTMLElement>('.tab-panel'));

  const activateSubTab = (btn: HTMLButtonElement) => {
    const target = btn.dataset.tab;
    if (target !== 'transcript') closeCaptionLookup();
    tabBtns.forEach((b) => {
      const isActive = b === btn;
      b.classList.toggle('active', isActive);
      b.setAttribute('aria-selected', String(isActive));
    });
    panels.forEach((p) => p.classList.toggle('active', p.id === `tab-${target}`));
    if (target === 'export') {
      updateExportButtonsState();
    }
  };

  tabBtns.forEach((btn) => {
    btn.addEventListener('click', () => activateSubTab(btn));
  });
  wireTablistKeyboardNav(tabBtns, activateSubTab);

  document.getElementById('btn-ui-lang')?.addEventListener('click', async () => {
    const nextLocale: UiLocale = settings.uiLocale === 'en' ? 'vi' : 'en';
    await saveSettings({ uiLocale: nextLocale });
  });
}

function getPreviewSamplePair(sourceLang: string, targetLang: string): { src: string; trans: string } {
  const srcKey = sourceLang.startsWith('zh') || sourceLang === 'auto' ? 'zh' : sourceLang;
  const src = SAMPLE_PREVIEW_SRC[srcKey] || SAMPLE_PREVIEW_SRC.en;
  const trans = SAMPLE_PREVIEW_TARGET[targetLang] || SAMPLE_PREVIEW_TARGET.en;
  return { src, trans };
}

const PREVIEW_PUNCT_RE = /^[，,、；;。？！?!：:]$/;
const PREVIEW_CLAUSE_SPLIT_RE = /([。？！；，、]|[.!?;:]+(?=\s+\S)|,(?!\d)(?=\s+\S))/g;

function appendPreviewClauseGaps(el: HTMLElement, text: string, clauseGapPx: number): void {
  el.innerHTML = '';
  const parts = text.split(PREVIEW_CLAUSE_SPLIT_RE);
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i];
    if (!part) continue;
    if (i % 2 === 1 && i < parts.length - 1 && parts.slice(i + 1).join('').trim().length > 0) {
      const sp = document.createElement('span');
      sp.className = 'pv-clause-sep';
      sp.style.marginRight = `${clauseGapPx}px`;
      sp.textContent = part;
      el.appendChild(sp);
    } else {
      el.appendChild(document.createTextNode(part));
    }
  }
}

function renderLivePreview(): void {
  if (!previewBoxEl || !settings) return;
  previewBoxEl.style.background = hexToRgba(
    settings.overlayBgColor || '#0f172a',
    settings.overlayOpacity ?? 0.88
  );
  previewBoxEl.innerHTML = '';

  const isChinese =
    (settings.sourceLang || 'zh-TW').startsWith('zh') || settings.sourceLang === 'auto';
  const clauseGap = settings.clauseGapPx ?? 22;
  const wordGap = settings.wordSpacing === false ? 0 : (settings.wordGapPx ?? 11);
  const sample = getPreviewSamplePair(settings.sourceLang || 'zh-TW', settings.targetLang || 'vi');

  if (isChinese) {
    const zhLine = document.createElement('div');
    zhLine.className = `pv-zh-line ${settings.pinyinPosition === 'below' ? 'pinyin-below' : ''}`;
    zhLine.style.columnGap = `${wordGap}px`;
    zhLine.style.setProperty('--pv-gloss-size', `${settings.glossFontSize || 11}px`);
    let lineHasGloss = false;

    const clauseTokens = analyzeChineseSentence(sample.src);
    clauseTokens.forEach((tok, tIdx) => {
      if (!tok.isChineseWord) {
        const p = document.createElement('span');
        p.textContent = tok.surface;
        p.style.fontSize = `${settings.zhFontSize}px`;
        p.style.color = settings.zhColor || '#ffffff';
        p.style.marginLeft = `-${Math.round(wordGap * 0.5)}px`;
        if (PREVIEW_PUNCT_RE.test(tok.surface.trim()) && tIdx < clauseTokens.length - 1) {
          p.style.marginRight = `${clauseGap}px`;
        }
        zhLine.appendChild(p);
        return;
      }

      const st = evaluateTokenVisualStyle(tok, settings, EMPTY_SET, EMPTY_SET);
      const wEl = document.createElement('span');
      wEl.className = 'pv-word';
      wEl.style.color =
        st.colorType === 'high'
          ? settings.highLevelColor || '#fbbf24'
          : settings.zhColor || '#ffffff';

      if (settings.showPinyin && (!settings.readingAppearance?.filterPinyin || st.showPinyin) && tok.pinyin) {
        const py = document.createElement('span');
        py.className = 'pv-py';
        py.style.fontSize = `${settings.zhFontSize * (settings.readingAppearance?.pinyinSize ?? 67) / 100}px`;
        if (settings.pinyinColor) py.style.color = settings.pinyinColor;
        py.textContent = tok.pinyin;
        wEl.appendChild(py);
      }

      const hz = document.createElement('span');
      hz.className = 'pv-hz';
      hz.style.fontSize = `${settings.zhFontSize}px`;
      hz.textContent = tok.surface;
      wEl.appendChild(hz);

      const previewGloss = PREVIEW_INLINE_GLOSS[tok.surface];
      if (st.showInlineGloss && previewGloss) {
        lineHasGloss = true;
        wEl.classList.add('has-word-gloss');
        const glossEl = document.createElement('span');
        glossEl.className = 'pv-gloss';
        glossEl.style.color = settings.viColor || '#cbd5e1';
        glossEl.textContent = settings.targetLang === 'en' ? previewGloss.en : previewGloss.vi;
        wEl.appendChild(glossEl);
      }

      zhLine.appendChild(wEl);
    });
    if (lineHasGloss) zhLine.classList.add('has-gloss');
    previewBoxEl.appendChild(zhLine);
  } else {
    const srcLine = document.createElement('div');
    srcLine.style.fontSize = `${settings.zhFontSize}px`;
    srcLine.style.color = settings.zhColor || '#ffffff';
    appendPreviewClauseGaps(srcLine, sample.src, clauseGap);
    previewBoxEl.appendChild(srcLine);
  }

  const viLine = document.createElement('div');
  viLine.className = 'pv-vi';
  viLine.classList.toggle('hidden', settings.showSentenceTranslation === false);
  viLine.style.fontSize = `${settings.viFontSize}px`;
  viLine.style.color = settings.viColor || '#cbd5e1';
  appendPreviewClauseGaps(viLine, sample.trans, clauseGap);
  previewBoxEl.appendChild(viLine);
}

async function triggerToggleMeetOrDemo(): Promise<void> {
  if (meetTabStatus.hasMeetTab) {
    const res = await chrome.runtime.sendMessage({ type: 'TOGGLE_MEET_CC' }).catch(() => null);
    if (!res?.ok) {
      await chrome.runtime.sendMessage({ type: 'INJECT_DEMO_CAPTIONS' }).catch(() => {});
    } else {
      setTimeout(() => refreshMeetStatus().catch(() => {}), 800);
    }
  } else {
    await chrome.runtime.sendMessage({ type: 'INJECT_DEMO_CAPTIONS' }).catch(() => {});
  }
}

function setupTranscriptActions(): void {
  const histSel = document.getElementById('sel-session-history') as HTMLSelectElement;
  const renameRow = document.getElementById('session-rename-row') as HTMLDivElement | null;
  const renameInp = document.getElementById('inp-rename-session') as HTMLInputElement | null;

  const closeRenameRow = () => {
    renameRow?.classList.add('hidden');
  };

  const commitRename = async () => {
    const newTitle = (renameInp?.value || '').trim();
    const viewed = getViewedSession();
    if (!newTitle || !viewed) {
      closeRenameRow();
      return;
    }
    const targetId = selectedTranscriptSessionId === 'live' ? viewed.id || 'live' : viewed.id || selectedTranscriptSessionId;
    const res = await chrome.runtime
      .sendMessage({ type: 'RENAME_SESSION', sessionId: targetId, title: newTitle })
      .catch(() => null);
    if (res?.ok) {
      if (res.session) activeLiveSession = res.session;
      if (Array.isArray(res.archive)) archivedSessions = res.archive;
      populateSessionSelectors();
    }
    closeRenameRow();
  };

  document.getElementById('btn-rename-session')?.addEventListener('click', () => {
    const viewed = getViewedSession();
    if (!viewed || !renameRow || !renameInp) return;
    renameInp.value = getSessionDisplayTitle(viewed);
    renameRow.classList.remove('hidden');
    renameInp.focus();
    renameInp.select();
  });

  document.getElementById('btn-rename-save')?.addEventListener('click', () => {
    commitRename().catch(() => {});
  });
  document.getElementById('btn-rename-cancel')?.addEventListener('click', closeRenameRow);
  renameInp?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      commitRename().catch(() => {});
    } else if (e.key === 'Escape') {
      closeRenameRow();
    }
  });

  histSel.addEventListener('change', () => {
    closeRenameRow();
    selectedTranscriptSessionId = histSel.value;
    renderTranscript(true);
    updateExportButtonsState();
  });

  const searchInp = document.getElementById('search-input') as HTMLInputElement;
  searchInp.addEventListener('input', () => {
    searchQuery = searchInp.value.trim().toLowerCase();
    renderTranscript(true);
  });

  const retryButton = document.getElementById('btn-retry-translation') as HTMLButtonElement;
  retryButton.addEventListener('click', async () => {
    retryButton.disabled = true;
    try {
      await chrome.runtime.sendMessage({ type: 'RETRY_TRANSLATION' });
    } catch (error) {
      console.warn('Retry translation failed:', error);
    } finally {
      retryButton.disabled = false;
    }
  });

  document.getElementById('btn-start-meet-cc')?.addEventListener('click', () => {
    triggerToggleMeetOrDemo().catch(() => {});
  });

  const toggleMicListening = async () => {
    if (micController?.isRunning()) {
      micController.stop();
      return;
    }
    const groqKey = (settings?.groqApiKey || '').trim();
    if (!groqKey) {
      const settingsTab = document.querySelector<HTMLButtonElement>('#top-tab-settings');
      settingsTab?.click();
      const groqInp = document.getElementById('inp-groq-api-key') as HTMLInputElement | null;
      const groqRes = document.getElementById('groq-key-test-result');
      if (groqRes) {
        groqRes.textContent =
          settings?.uiLocale === 'en'
            ? 'Enter a free Groq API Key from console.groq.com/keys to use Mic'
            : 'Nhập Groq API Key miễn phí tại console.groq.com/keys để dùng Mic';
      }
      groqInp?.focus();
      return;
    }
    await micController?.start();
  };

  document.getElementById('btn-mic-listen')?.addEventListener('click', () => {
    toggleMicListening().catch(() => {});
  });

  document.getElementById('btn-empty-mic-listen')?.addEventListener('click', () => {
    toggleMicListening().catch(() => {});
  });

  document.getElementById('btn-empty-toggle-cc')?.addEventListener('click', () => {
    triggerToggleMeetOrDemo().catch(() => {});
  });

  document.getElementById('btn-try-sample')?.addEventListener('click', async () => {
    await chrome.runtime.sendMessage({ type: 'INJECT_DEMO_CAPTIONS' }).catch(() => {});
  });

  document.getElementById('btn-clear')?.addEventListener('click', async () => {
    const viewed = getViewedSession();
    if (!viewed) return;

    const isEn = settings?.uiLocale === 'en';
    if (selectedTranscriptSessionId !== 'live' && viewed.id) {
      if (!confirm(isEn ? 'Delete this archived session?' : 'Xoá phiên họp đã lưu này khỏi lịch sử?'))
        return;
      const res = await chrome.runtime.sendMessage({
        type: 'DELETE_ARCHIVED_SESSION',
        sessionId: viewed.id
      });
      if (Array.isArray(res?.archive)) archivedSessions = res.archive;
      selectedTranscriptSessionId = 'live';
      populateSessionSelectors();
      renderAll();
      return;
    }

    if (viewed.segments.length === 0) return;
    if (!confirm(isEn ? 'Clear captions in current session?' : 'Xoá phụ đề của phiên hiện tại?'))
      return;
    explanations.clear();
    const res = await chrome.runtime.sendMessage({ type: 'CLEAR_SESSION' });
    if (res?.ok) {
      activeLiveSession = res.session;
      populateSessionSelectors();
      renderAll();
    }
  });

  listEl.addEventListener('scroll', () => {
    const distanceToBottom = listEl.scrollHeight - listEl.scrollTop - listEl.clientHeight;
    autoScroll = distanceToBottom < 65;
    jumpBtnEl.classList.toggle('hidden', autoScroll);
  });

  jumpBtnEl.addEventListener('click', () => {
    autoScroll = true;
    listEl.scrollTop = listEl.scrollHeight;
    jumpBtnEl.classList.add('hidden');
  });
}

function updateExportButtonsState(): void {
  const expSessionSel = document.getElementById('sel-export-session') as HTMLSelectElement | null;
  const targetSession = getViewedSession(expSessionSel?.value || 'live');
  const hasSegments = Boolean(targetSession && targetSession.segments.length > 0);

  const sendBtn = document.getElementById('btn-send-notebooklm') as HTMLButtonElement | null;
  const dlBtn = document.getElementById('btn-download-md') as HTMLButtonElement | null;
  const copyBtn = document.getElementById('btn-copy-all') as HTMLButtonElement | null;
  const sumBtn = document.getElementById('btn-generate-summary') as HTMLButtonElement | null;
  const clearBtn = document.getElementById('btn-clear') as HTMLButtonElement | null;

  if (sendBtn) sendBtn.disabled = !hasSegments;
  if (dlBtn) dlBtn.disabled = !hasSegments;
  if (copyBtn) copyBtn.disabled = !hasSegments;
  if (sumBtn) sumBtn.disabled = !hasSegments;

  const viewedTranscript = getViewedSession(selectedTranscriptSessionId);
  if (clearBtn) {
    clearBtn.disabled = !viewedTranscript || viewedTranscript.segments.length === 0;
  }

  exportEmptyHintEl?.classList.toggle('hidden', hasSegments);
}

function showExportStatusWithActions(
  msg: string,
  isWarn: boolean,
  actions?: { label: string; onClick: () => void }[]
): void {
  exportStatusEl.innerHTML = '';
  exportStatusEl.className = `status-note ${isWarn ? 'warn' : ''}`;
  const textDiv = document.createElement('div');
  textDiv.textContent = msg;
  exportStatusEl.appendChild(textDiv);

  if (actions && actions.length > 0) {
    const actRow = document.createElement('div');
    actRow.className = 'status-actions';
    for (const act of actions) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'sample-link-btn';
      btn.textContent = act.label;
      btn.addEventListener('click', act.onClick);
      actRow.appendChild(btn);
    }
    exportStatusEl.appendChild(actRow);
  }
}

function setupExportActions(): void {
  const sendNblmBtn = document.getElementById('btn-send-notebooklm') as HTMLButtonElement;
  const alsoDlChk = document.getElementById('chk-also-download-md') as HTMLInputElement;
  const expTransChk = document.getElementById('chk-export-translation') as HTMLInputElement;
  const expPinyinChk = document.getElementById('chk-export-pinyin') as HTMLInputElement;
  const expSessionSel = document.getElementById('sel-export-session') as HTMLSelectElement;
  const savedSel = document.getElementById('sel-saved-notebooks') as HTMLSelectElement;
  const urlInp = document.getElementById('inp-default-notebook-url') as HTMLInputElement;

  const getExportOpts = () => ({
    includePinyin: expPinyinChk.checked,
    includeTranslation: expTransChk.checked
  });

  expSessionSel.addEventListener('change', () => updateExportButtonsState());

  document.getElementById('btn-export-try-sample')?.addEventListener('click', async () => {
    await chrome.runtime.sendMessage({ type: 'INJECT_DEMO_CAPTIONS' }).catch(() => {});
  });

  expTransChk.addEventListener('change', () => {
    saveSettings({ exportIncludeTranslation: expTransChk.checked }).catch(() => {});
  });
  expPinyinChk.addEventListener('change', () => {
    saveSettings({ exportIncludePinyin: expPinyinChk.checked }).catch(() => {});
  });

  const defaultNbGuideEl = document.getElementById('default-nb-guide') as HTMLDivElement;

  const updateDefaultNbGuideVisibility = () => {
    const hasLink = isValidNotebookLMUrl(urlInp.value);
    defaultNbGuideEl?.classList.toggle('hidden', hasLink);
  };

  savedSel.addEventListener('change', async () => {
    if (savedSel.value) {
      urlInp.value = savedSel.value;
      updateDefaultNbGuideVisibility();
      await saveSettings({ defaultNotebookUrl: savedSel.value });
    }
  });

  urlInp.addEventListener('input', updateDefaultNbGuideVisibility);
  urlInp.addEventListener('change', async () => {
    updateDefaultNbGuideVisibility();
    await saveSettings({ defaultNotebookUrl: urlInp.value.trim() });
  });

  const withResolvedTitle = (session: MeetingSession): MeetingSession => ({
    ...session,
    title: getSessionDisplayTitle(session)
  });

  const downloadSessionTxt = (targetSession: MeetingSession) => {
    const resolved = withResolvedTitle(targetSession);
    const txt = buildMarkdownExport(resolved, [], getExportOpts());
    const datePart = new Date(resolved.startedAt).toISOString().slice(0, 10);
    downloadTextFile(`meet-${resolved.meetingCode}-${datePart}.txt`, txt);
    showExportStatus(
      settings?.uiLocale === 'en' ? 'Downloaded .txt file.' : 'Đã tải xuống file văn bản (.txt).'
    );
  };

  const executeNotebookLMSend = async (useSampleIfEmpty = false) => {
    const isEn = settings?.uiLocale === 'en';
    const rawTargetSession = getViewedSession(expSessionSel.value);
    const targetSession = rawTargetSession ? withResolvedTitle(rawTargetSession) : null;
    const typedUrl = normalizeNotebookLMUrl(urlInp.value);
    const hasValidTypedUrl = isValidNotebookLMUrl(typedUrl);

    if (!hasValidTypedUrl) {
      updateDefaultNbGuideVisibility();
      urlInp.focus();
      showExportStatus(
        isEn
          ? 'Please set your Default Notebook URL first using the 2 steps above.'
          : 'Bạn chưa gắn link Notebook mặc định! Hãy làm theo 2 bước hướng dẫn màu xanh ở trên để dán link Notebook.',
        true
      );
      return;
    }

    if ((!targetSession || targetSession.segments.length === 0) && !useSampleIfEmpty) {
      updateExportButtonsState();
      return;
    }

    sendNblmBtn.disabled = true;
    const exportOptions = getExportOpts();
    let copiedToClipboard = false;
    let lastContent = '';
    try {
      if (targetSession && targetSession.segments.length > 0) {
        const localPreview = buildNotebookLMSource(targetSession, [], exportOptions);
        lastContent = localPreview.content;
        copiedToClipboard = await safeCopyText(localPreview.content);
      }

      await saveSettings({
        notebookTargetMode: 'saved_notebook',
        defaultNotebookUrl: typedUrl
      });

      const res = await chrome.runtime.sendMessage({
        type: 'PREPARE_NOTEBOOKLM',
        sessionId: targetSession?.id,
        meetingCode: targetSession?.meetingCode,
        sessionSnapshot:
          targetSession && targetSession.segments.length > 0 ? targetSession : undefined,
        exportOptions,
        targetMode: 'saved_notebook',
        targetNotebookUrl: typedUrl,
        useSampleIfEmpty
      });
      if (!res?.ok) throw new Error(res?.error || 'Failed to prepare NotebookLM payload');

      lastContent = res.content || lastContent;
      if (!copiedToClipboard && res.content) {
        copiedToClipboard = await safeCopyText(res.content);
      }
      if (alsoDlChk.checked && res.mdContent) {
        downloadTextFile(res.fileName || 'meet-transcript.txt', res.mdContent);
      }

      if (copiedToClipboard) {
        showExportStatus(
          isEn
            ? 'Copied to clipboard & opened NotebookLM for auto-upload (press Cmd+V / Ctrl+V if auto-upload fails).'
            : 'Đã sao chép vào bộ nhớ & mở trang Notebook mới để tự động tải lên (nếu tải tự động lỗi, nhấn Cmd+V / Ctrl+V để dán).'
        );
      } else {
        showExportStatusWithActions(
          isEn
            ? 'Opened NotebookLM, but automatic clipboard copy failed. Retry copy or download .txt instead.'
            : 'Đã mở NotebookLM, nhưng không thể tự sao chép vào bộ nhớ (Clipboard). Bạn có thể thử lại hoặc tải file .txt.',
          true,
          [
            {
              label: t('btnRetry'),
              onClick: async () => {
                const ok = await safeCopyText(lastContent);
                if (ok) {
                  showExportStatus(
                    isEn ? 'Copied to clipboard!' : 'Đã sao chép thành công vào bộ nhớ!'
                  );
                }
              }
            },
            ...(targetSession
              ? [{ label: t('btnDownloadTxt'), onClick: () => downloadSessionTxt(targetSession) }]
              : [])
          ]
        );
      }
    } catch (err) {
      if (targetSession && targetSession.segments.length > 0 && !copiedToClipboard) {
        const fallbackDoc = buildNotebookLMSource(targetSession, [], exportOptions);
        lastContent = fallbackDoc.content;
        copiedToClipboard = await safeCopyText(fallbackDoc.content);
      }
      const errMsg = err instanceof Error ? err.message : String(err);
      if (copiedToClipboard) {
        showExportStatus(
          isEn
            ? `Copied transcript to clipboard. Please open NotebookLM and paste (${errMsg}).`
            : `Đã sao chép toàn bộ nội dung vào bộ nhớ (Clipboard). Vui lòng mở Notebook và nhấn Cmd+V / Ctrl+V để dán! (${errMsg})`,
          true
        );
      } else {
        showExportStatusWithActions(
          isEn
            ? `Failed to send and could not copy to clipboard (${errMsg}). Please retry or download .txt.`
            : `Gửi thất bại và không thể sao chép vào bộ nhớ (${errMsg}). Hãy bấm Thử lại hoặc Tải file .txt.`,
          true,
          [
            {
              label: t('btnRetry'),
              onClick: () => executeNotebookLMSend(useSampleIfEmpty).catch(() => {})
            },
            ...(targetSession
              ? [{ label: t('btnDownloadTxt'), onClick: () => downloadSessionTxt(targetSession) }]
              : [])
          ]
        );
      }
    } finally {
      updateExportButtonsState();
    }
  };

  sendNblmBtn.addEventListener('click', () => {
    executeNotebookLMSend(false).catch(() => {});
  });

  document.getElementById('btn-download-md')?.addEventListener('click', () => {
    const targetSession = getViewedSession(expSessionSel.value);
    if (!targetSession || targetSession.segments.length === 0) return;
    downloadSessionTxt(targetSession);
  });

  const performCopyAll = async () => {
    const isEn = settings?.uiLocale === 'en';
    const targetSession = getViewedSession(expSessionSel.value);
    if (!targetSession || targetSession.segments.length === 0) return;
    const text = buildMarkdownExport(targetSession, [], getExportOpts());
    const ok = await safeCopyText(text);
    if (ok) {
      showExportStatus(
        isEn
          ? 'Copied full transcript to clipboard.'
          : 'Đã sao chép toàn bộ phụ đề vào Clipboard.'
      );
    } else {
      showExportStatusWithActions(
        isEn
          ? 'Could not copy to clipboard. Please retry or download .txt.'
          : 'Không thể sao chép vào Clipboard. Hãy bấm Thử lại hoặc Tải file .txt.',
        true,
        [
          { label: t('btnRetry'), onClick: () => performCopyAll().catch(() => {}) },
          { label: t('btnDownloadTxt'), onClick: () => downloadSessionTxt(targetSession) }
        ]
      );
    }
  };

  document.getElementById('btn-copy-all')?.addEventListener('click', () => {
    performCopyAll().catch(() => {});
  });

  const summaryBtn = document.getElementById('btn-generate-summary') as HTMLButtonElement;
  summaryBtn.addEventListener('click', async () => {
    const isEn = settings?.uiLocale === 'en';
    const targetSession = getViewedSession(expSessionSel.value);
    if (!targetSession || targetSession.segments.length === 0) return;
    summaryBtn.disabled = true;
    const origLabel = summaryBtn.textContent;
    summaryBtn.textContent = isEn ? 'Analyzing meeting...' : 'Đang phân tích cuộc họp...';
    summaryBoxEl.classList.remove('hidden');
    summaryBoxEl.textContent = isEn ? 'Generating summary...' : 'Đang tổng hợp biên bản...';

    try {
      const res = await chrome.runtime.sendMessage({
        type: 'GENERATE_SUMMARY',
        sessionId: targetSession.id,
        meetingCode: targetSession.meetingCode
      });
      if (!res?.ok) throw new Error(res?.error || 'Could not generate summary');
      summaryBoxEl.textContent = res.summary;
    } catch (err) {
      summaryBoxEl.textContent = `Error: ${err instanceof Error ? err.message : String(err)}`;
    } finally {
      summaryBtn.textContent = origLabel;
      updateExportButtonsState();
    }
  });
}

function setupSettingsActions(): void {
  const apiKeyInp = document.getElementById('inp-api-key') as HTMLInputElement;
  const toggleKeyBtn = document.getElementById('btn-toggle-key') as HTMLButtonElement;
  const testKeyBtn = document.getElementById('btn-test-key') as HTMLButtonElement;
  const testResultEl = document.getElementById('key-test-result') as HTMLDivElement;

  const groqKeyInp = document.getElementById('inp-groq-api-key') as HTMLInputElement;
  const toggleGroqKeyBtn = document.getElementById('btn-toggle-groq-key') as HTMLButtonElement;
  const testGroqKeyBtn = document.getElementById('btn-test-groq-key') as HTMLButtonElement;
  const groqTestResultEl = document.getElementById('groq-key-test-result') as HTMLDivElement;
  const opacityInp = document.getElementById('inp-opacity') as HTMLInputElement;
  const opacityLbl = document.getElementById('lbl-opacity') as HTMLSpanElement;
  const speechRateRng = document.getElementById('rng-speech-rate') as HTMLInputElement | null;
  const speechRateLbl = document.getElementById('lbl-speech-rate') as HTMLSpanElement | null;

  const wordGapRng = document.getElementById('rng-word-gap') as HTMLInputElement;
  const wordGapLbl = document.getElementById('lbl-word-gap') as HTMLSpanElement;

  const clauseGapRng = document.getElementById('rng-clause-gap') as HTMLInputElement;
  const clauseGapLbl = document.getElementById('lbl-clause-gap') as HTMLSpanElement;

  const minUnitsRng = document.getElementById('rng-min-units') as HTMLInputElement;
  const minUnitsNum = document.getElementById('inp-min-units') as HTMLInputElement;

  const hidePresetSel = document.getElementById('sel-hide-pinyin-preset') as HTMLSelectElement;
  const hideRng = document.getElementById('rng-hide-pinyin') as HTMLInputElement;
  const hideNum = document.getElementById('inp-hide-pinyin') as HTMLInputElement;

  const hideLookupPresetSel = document.getElementById('sel-hide-lookup-preset') as HTMLSelectElement;
  const hideLookupRng = document.getElementById('rng-hide-lookup') as HTMLInputElement;
  const hideLookupNum = document.getElementById('inp-hide-lookup') as HTMLInputElement;

  const highRng = document.getElementById('rng-high-level') as HTMLInputElement;
  const highNum = document.getElementById('inp-high-level') as HTMLInputElement;

  setupFontSizes();
  const engineSelect = document.getElementById('sel-translation-mode') as HTMLSelectElement;
  const engineStatus = document.getElementById('engine-save-status') as HTMLElement;
  engineSelect.addEventListener('change', async () => {
    engineStatus.classList.add('hidden');
    try {
      await setTranslationMode(engineSelect.value as TranslationEngineMode);
    } catch {
      engineSelect.value =
        settings.translationMode === 'gemini_only' ? 'hybrid' : settings.translationMode;
      engineStatus.textContent = t('statusEngineSaveError');
      engineStatus.classList.remove('hidden');
    }
  });

  const pinyinColor = document.getElementById('inp-pinyin-color') as HTMLInputElement;
  const savePinyinColor = () => saveSettings({ pinyinColor: pinyinColor.value }).catch(console.warn);
  pinyinColor.addEventListener('change', savePinyinColor);

  document.getElementById('btn-reset-overlay-pos')?.addEventListener('click', async () => {
    await saveSettings({
      overlayWidth: undefined, overlayHeight: DEFAULT_OVERLAY_HEIGHT,
      overlayLeft: undefined, overlayTop: undefined
    });
    await chrome.runtime.sendMessage({ type: 'RESET_OVERLAY_POSITION' }).catch(() => {});
  });

  document.getElementById('btn-clear-translation-cache')?.addEventListener('click', async () => {
    const statusEl = document.getElementById('translation-cache-status');
    const isEn = settings?.uiLocale === 'en';
    await chrome.runtime.sendMessage({ type: 'CLEAR_PAGE_TRANSLATION_CACHE' }).catch(() => {});
    if (statusEl) {
      statusEl.textContent = isEn
        ? 'Translation cache cleared (0 entries).'
        : 'Đã xoá bộ nhớ đệm dịch trang (0 mục).';
    }
  });

  document.getElementById('btn-preset-dark')?.addEventListener('click', async () => {
    await saveSettings({
      overlayBgColor: '#0f172a',
      zhColor: '#ffffff',
      pinyinColor: undefined,
      highLevelColor: '#fbbf24',
      viColor: '#cbd5e1',
      overlayOpacity: 0.88
    });
  });

  document.getElementById('btn-preset-light')?.addEventListener('click', async () => {
    await saveSettings({
      overlayBgColor: '#ffffff',
      zhColor: '#334155',
      pinyinColor: undefined,
      highLevelColor: '#d97706',
      viColor: '#0f172a',
      overlayOpacity: 0.95
    });
  });

  hidePresetSel.addEventListener('change', () => {
    if (hidePresetSel.value !== 'custom') {
      hideRng.value = hidePresetSel.value;
      hideNum.value = hidePresetSel.value;
      bindSave();
    }
  });
  hideRng.addEventListener('input', () => {
    hideNum.value = hideRng.value;
    syncPresetSelectValue(hidePresetSel, Number(hideRng.value));
    bindSave();
  });
  hideNum.addEventListener('change', () => {
    const clamped = Math.max(0, Math.min(5000, Number(hideNum.value || 0)));
    hideNum.value = String(clamped);
    hideRng.value = String(clamped);
    syncPresetSelectValue(hidePresetSel, clamped);
    bindSave();
  });

  hideLookupPresetSel.addEventListener('change', () => {
    if (hideLookupPresetSel.value !== 'custom') {
      hideLookupRng.value = hideLookupPresetSel.value;
      hideLookupNum.value = hideLookupPresetSel.value;
      bindSave();
    }
  });
  hideLookupRng.addEventListener('input', () => {
    hideLookupNum.value = hideLookupRng.value;
    syncPresetSelectValue(hideLookupPresetSel, Number(hideLookupRng.value));
    bindSave();
  });
  hideLookupNum.addEventListener('change', () => {
    const clamped = Math.max(0, Math.min(5000, Number(hideLookupNum.value || 0)));
    hideLookupNum.value = String(clamped);
    hideLookupRng.value = String(clamped);
    syncPresetSelectValue(hideLookupPresetSel, clamped);
    bindSave();
  });

  minUnitsRng.addEventListener('input', () => {
    minUnitsNum.value = minUnitsRng.value;
    bindSave();
  });
  minUnitsNum.addEventListener('change', () => {
    const clamped = Math.max(5, Math.min(80, Number(minUnitsNum.value || 12)));
    minUnitsNum.value = String(clamped);
    minUnitsRng.value = String(Math.min(60, clamped));
    bindSave();
  });

  highRng.addEventListener('input', () => {
    highNum.value = highRng.value;
    bindSave();
  });
  highNum.addEventListener('change', () => {
    const clamped = Math.max(0, Math.min(5000, Number(highNum.value || 0)));
    highNum.value = String(clamped);
    highRng.value = String(clamped);
    bindSave();
  });

  toggleKeyBtn.addEventListener('click', () => {
    const isPwd = apiKeyInp.type === 'password';
    apiKeyInp.type = isPwd ? 'text' : 'password';
    toggleKeyBtn.textContent = isPwd ? t('btnHideKey') : t('btnShowKey');
  });

  document.getElementById('btn-save-key')!.onclick = async () => {
    const apiKey = apiKeyInp.value.trim();
    const keys = settings?.geminiKeys ?? [];
    if (!apiKey || keys.some(key => key.apiKey === apiKey)) {
      testResultEl.textContent = 'Enter a new API key.';
      return;
    }
    if (await persistKeys([...keys, {
      id: crypto.randomUUID(), name: `Key ${keys.length + 1}`, apiKey, enabled: true
    }])) {
      apiKeyInp.value = '';
      apiKeyInp.type = 'password';
      toggleKeyBtn.textContent = t('btnShowKey');
    }
  };

  testKeyBtn.onclick = async () => {
    testKeyBtn.disabled = true;
    try {
      for (const key of settings?.geminiKeys ?? []) {
        if (key.enabled) await checkKey(key.id);
      }
    } finally {
      testKeyBtn.disabled = false;
    }
  };

  toggleGroqKeyBtn.addEventListener('click', () => {
    const isPwd = groqKeyInp.type === 'password';
    groqKeyInp.type = isPwd ? 'text' : 'password';
    toggleGroqKeyBtn.textContent = isPwd ? t('btnHideKey') : t('btnShowKey');
  });

  testGroqKeyBtn.addEventListener('click', async () => {
    const isEn = settings?.uiLocale === 'en';
    const key = groqKeyInp.value.trim() || settings?.groqApiKey;
    if (!key) {
      groqTestResultEl.textContent = isEn
        ? 'Please enter a Groq API Key first'
        : 'Hãy nhập Groq API Key trước';
      return;
    }

    testGroqKeyBtn.disabled = true;
    groqTestResultEl.textContent = isEn ? 'Testing...' : 'Đang kiểm tra...';
    try {
      const res = await testGroqApiKey(key);
      groqTestResultEl.textContent = res.ok ? 'OK' : 'Check Groq key and connectivity.';
    } catch (err) {
      groqTestResultEl.textContent = 'Check Groq storage and connectivity.';
    } finally {
      testGroqKeyBtn.disabled = false;
    }
  });

  const bindSave = () => {
    const srcLang = (document.getElementById('sel-source-lang') as HTMLSelectElement).value;
    const isChineseOrAuto = srcLang.startsWith('zh') || srcLang === 'auto';
    chineseSettingsGroupEl.classList.toggle('hidden', !isChineseOrAuto);
    rowShowInlineGlossEl?.classList.toggle('hidden', !isChineseOrAuto);

    const enableLvlColor = (document.getElementById('chk-enable-level-color') as HTMLInputElement)
      .checked;
    document
      .getElementById('high-level-threshold-wrap')
      ?.classList.toggle('hidden', !enableLvlColor);
    document
      .getElementById('row-high-color')
      ?.classList.toggle('hidden', !isChineseOrAuto || !enableLvlColor);

    const opVal = Number(opacityInp.value || 0.88);
    opacityLbl.textContent = `${Math.round(opVal * 100)}%`;

    const rawSpeechRate = Number(speechRateRng?.value || 1);
    const speechRateVal = Number.isFinite(rawSpeechRate)
      ? Math.min(2, Math.max(0.5, rawSpeechRate))
      : 1.0;
    if (speechRateLbl) {
      speechRateLbl.textContent = formatSpeechRateLabel(speechRateVal);
    }

    const gapVal = Number(wordGapRng.value ?? 11);
    wordGapLbl.textContent = String(gapVal);

    const clauseGapVal = Number(clauseGapRng.value ?? 22);
    clauseGapLbl.textContent = String(clauseGapVal);

    const minUnitsVal = Math.max(5, Math.min(80, Number(minUnitsNum.value ?? 12)));
    const sentencesPerBlockVal = Number(
      (document.getElementById('sel-sentences-per-block') as HTMLSelectElement).value || 2
    );

    const wordLookupMode = (document.getElementById('sel-word-lookup') as HTMLSelectElement)
      .value as WordLookupMode;
    const showSentenceTranslation =
      (document.getElementById('chk-show-sentence-trans') as HTMLInputElement | null)?.checked ?? true;
    const showInlineGloss =
      (document.getElementById('chk-show-inline-gloss') as HTMLInputElement | null)?.checked ?? true;
    document
      .getElementById('hide-lookup-threshold-block')
      ?.classList.toggle('hidden', !showInlineGloss);
    document
      .getElementById('row-gloss-font-size')
      ?.classList.toggle('hidden', !isChineseOrAuto || !showInlineGloss);

    const next: Partial<ExtensionSettings> = {

      sourceLang: srcLang,
      targetLang: (document.getElementById('sel-target-lang') as HTMLSelectElement).value,
      liveModel: (document.getElementById('sel-live-model') as HTMLSelectElement).value || settings!.liveModel,
      fallbackLiveModel: (document.getElementById('sel-fallback-model') as HTMLSelectElement).value || settings!.fallbackLiveModel,
      meetingContext: (document.getElementById('inp-meeting-context') as HTMLInputElement).value,
      hideNativeCaptions: (document.getElementById('chk-hide-native') as HTMLInputElement).checked,
      showFloatingBox: (document.getElementById('chk-show-floating') as HTMLInputElement).checked,
      showSentenceTranslation,
      showInlineGloss,
      wordLookupMode,
      pinyinPosition: (document.getElementById('sel-pinyin-pos') as HTMLSelectElement)
        .value as PinyinPosition,
      wordSpacing: gapVal > 0,
      wordGapPx: gapVal,
      clauseGapPx: clauseGapVal,
      sentencesPerBlock: sentencesPerBlockVal,
      minBlockUnits: minUnitsVal,
      hidePinyinThreshold: Number(hideNum.value || 0),
      hideLookupThreshold: Number(hideLookupNum.value || 0),
      enableLevelColor: enableLvlColor,
      highLevelThreshold: Number(highNum.value || 600),
      showSpeakerInOverlay: (document.getElementById('chk-show-speaker') as HTMLInputElement)
        .checked,
      zhColor: (document.getElementById('inp-zh-color') as HTMLInputElement).value,
      highLevelColor: (document.getElementById('inp-high-color') as HTMLInputElement).value,
      viColor: (document.getElementById('inp-vi-color') as HTMLInputElement).value,
      overlayBgColor: (document.getElementById('inp-bg-color') as HTMLInputElement).value,
      overlayOpacity: opVal,
      overlayHeight: Number(
        (document.getElementById('inp-box-height') as HTMLInputElement).value || DEFAULT_OVERLAY_HEIGHT
      ),
      pageTranslationCacheEnabled: Boolean(
        (document.getElementById('chk-page-translation-cache') as HTMLInputElement | null)?.checked
      ),
      webLearningEnabled:
        (document.getElementById('chk-web-learning-enabled') as HTMLInputElement | null)?.checked ??
        true,
      sentenceShortcut: (document.querySelector<HTMLSelectElement>('#sentence-shortcut')?.value ??
        'alt_shift') as ExtensionSettings['sentenceShortcut'],
      webHoverLookupEnabled:
        (document.getElementById('chk-web-hover-lookup') as HTMLInputElement | null)?.checked ??
        true,
      webSelectionLookupEnabled:
        (document.getElementById('chk-web-selection-lookup') as HTMLInputElement | null)?.checked ??
        true,
      vocabCaptureSourceUrl: Boolean(
        (document.getElementById('chk-settings-vocab-capture-url') as HTMLInputElement | null)
          ?.checked
      ),
      speechLang: ((document.getElementById('sel-speech-lang') as HTMLSelectElement | null)
        ?.value === 'zh-CN'
        ? 'zh-CN'
        : 'zh-TW') as SpeechLang,
      speechVoiceURI:
        (document.getElementById('sel-speech-voice') as HTMLSelectElement | null)?.value || '',
      speechRate: speechRateVal
    };
    saveSettings(next).catch(() => {});
  };

  document.getElementById('tab-settings')?.addEventListener('change', event => {
    const input = event.target;
    if (!(input instanceof HTMLInputElement) || !input.dataset.readingPref ||
        input.id === 'inp-pinyin-color') return;
    const value = input.type === 'checkbox' ? input.checked
      : ['number', 'range'].includes(input.type) ? input.valueAsNumber : input.value;
    const readingAppearance = normalizeReadingAppearance({
      ...settings.readingAppearance, [input.dataset.readingPref]: value
    });
    settings = { ...settings, readingAppearance };
    renderReadingAppearance(settings);
    saveSettings({ readingAppearance }).catch(console.warn);
  });

  document.getElementById('remove-groq')!.onclick = () => {
    groqKeyInp.value = '';
    groqKeyInp.dispatchEvent(new Event('change'));
  };
  groqKeyInp.onchange = async () => {
    try {
      const groqApiKey = groqKeyInp.value.trim();
      await saveSettings({ groqApiKey });
      groqKeyInp.value = '';
      groqKeyInp.type = 'password';
      toggleGroqKeyBtn.textContent = t('btnShowKey');
      groqTestResultEl.textContent = groqApiKey ? 'Saved' : 'Removed';
    } catch {
      groqTestResultEl.textContent = 'Storage error. Retry saving.';
    }
  };
  for (const id of ['cardWidth', 'cardIconSize']) {
    const input = document.querySelector<HTMLInputElement>('#' + id);
    input?.addEventListener('change', () => {
      const size = Math.min(Number(input.max), Math.max(Number(input.min), input.valueAsNumber || Number(input.defaultValue)));
      input.value = String(size);
      saveSettings({ [id]: size }).catch(console.warn);
    });
  }
  const theme = document.querySelector<HTMLSelectElement>('#cardTheme');
  theme?.addEventListener('change', () => {
    saveSettings({cardTheme: theme.value as ExtensionSettings['cardTheme']}).catch(console.warn);
  });

  const mode = document.querySelector<HTMLSelectElement>('#sel-page-translation-mode')!;
  const consent = document.querySelector<HTMLInputElement>('#page-online-consent')!;
  mode.onchange = () => {
    consent.disabled = mode.value === 'local_only';
    if (consent.disabled) consent.checked = false;
    saveSettings({
      pageTranslationMode: mode.value as ExtensionSettings['pageTranslationMode'],
      ...(consent.disabled ? {pageOnlineConsent: false} : {})
    }).catch(console.warn);
  };
  consent.onchange = () => {
    saveSettings({pageOnlineConsent: consent.checked}).catch(console.warn);
  };
  const siteOnly = document.querySelector<HTMLInputElement>('#local-only-site')!;
  siteOnly.onchange = () => {
    const host = activeSiteState.hostname;
    if (!host) return;
    const sites = new Set(settings.localOnlySites);
    if (siteOnly.checked) sites.add(host);
    else sites.delete(host);
    saveSettings({localOnlySites: [...sites]}).catch(console.warn);
  };

  const controlIds = [
    'sel-source-lang',
    'sel-target-lang',
    'sel-live-model',
    'sel-fallback-model',
    'inp-meeting-context',
    'chk-hide-native',
    'chk-show-floating',
    'chk-show-speaker',
    'sel-sentences-per-block',
    'rng-min-units',
    'rng-clause-gap',
    'chk-show-sentence-trans',
    'chk-show-inline-gloss',
    'sel-word-lookup',
    'sel-pinyin-pos',
    'rng-word-gap',
    'chk-enable-level-color',
    'inp-zh-color',
    'inp-high-color',
    'inp-vi-color',
    'inp-bg-color',
    'inp-opacity',
    'inp-box-height',
    'chk-page-translation-cache',
    'chk-web-learning-enabled',
    'sentence-shortcut',
    'chk-web-hover-lookup',
    'chk-web-selection-lookup',
    'chk-settings-vocab-capture-url',
    'sel-speech-lang',
    'sel-speech-voice',
    'rng-speech-rate'
  ];

  controlIds.forEach((id) => {
    const el = document.getElementById(id);
    el?.addEventListener('change', bindSave);
    if (el instanceof HTMLInputElement && (el.type === 'color' || el.type === 'range')) {
      el.addEventListener('input', bindSave);
    }
  });

  if (typeof window !== 'undefined' && window.speechSynthesis?.addEventListener) {
    window.speechSynthesis.addEventListener('voiceschanged', () => {
      if (settings) populateSpeechVoiceOptions(settings);
    });
  }

  const blacklistInp = document.getElementById('inp-blacklist-host') as HTMLInputElement | null;
  const blacklistAddBtn = document.getElementById('btn-add-blacklist');
  const blacklistStatusEl = document.getElementById('blacklist-status');

  const addBlacklistHost = async () => {
    const raw = blacklistInp?.value || '';
    const host = normalizeSiteHostname(raw);
    if (!host) {
      if (blacklistStatusEl) {
        blacklistStatusEl.textContent = t('blacklistInvalid');
        blacklistStatusEl.classList.remove('hidden');
      }
      return;
    }
    blacklistStatusEl?.classList.add('hidden');
    if (blacklistInp) blacklistInp.value = '';
    const next = await setSiteBlacklist(host, true);
    settings = next;
    if (activeSiteState.supported && activeSiteState.hostname) {
      activeSiteState = {
        ...activeSiteState,
        blacklisted: isHostBlacklisted(next, activeSiteState.hostname),
        readingMode: getReadingModeForHost(next, activeSiteState.hostname)
      };
      renderCurrentSiteBar();
    }
    renderSiteBlacklist(next);
  };

  blacklistAddBtn?.addEventListener('click', () => {
    addBlacklistHost().catch(() => {});
  });
  blacklistInp?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      addBlacklistHost().catch(() => {});
    }
  });

  document.getElementById('btn-reset-all-reading-modes')?.addEventListener('click', () => {
    saveSettings({ siteReadingModes: {} })
      .then((next) => {
        settings = next;
        if (activeSiteState.supported && activeSiteState.hostname) {
          activeSiteState = {
            ...activeSiteState,
            readingMode: getReadingModeForHost(next, activeSiteState.hostname)
          };
          renderCurrentSiteBar();
        }
        renderSiteReadingModes(next);
      })
      .catch(() => {});
  });
}

function renderReadingAppearance(s: ExtensionSettings): void {
  const prefs = normalizeReadingAppearance(s.readingAppearance);
  for (const input of document.querySelectorAll<HTMLInputElement>('[data-reading-pref]')) {
    const value = prefs[input.dataset.readingPref as keyof typeof prefs];
    if (typeof value === 'boolean') input.checked = value;
    else if (input.type === 'color' && !value) input.value = '#64748b';
    else input.value = String(value);
  }
}

function renderSiteReadingModes(s: ExtensionSettings): void {
  const listEl = document.getElementById('site-reading-modes-list');
  const resetAllBtn = document.getElementById('btn-reset-all-reading-modes') as HTMLButtonElement | null;
  if (!listEl) return;

  const normalizedMap = new Map<string, Exclude<ReadingMode, 'off'>>();
  for (const [rawHost, mode] of Object.entries(s.siteReadingModes || {})) {
    const host = normalizeSiteHostname(rawHost);
    if (!host || !isActiveReadingMode(mode)) continue;
    normalizedMap.set(host, mode);
  }
  const entries = Array.from(normalizedMap.entries()).sort(([a], [b]) => a.localeCompare(b));
  resetAllBtn?.classList.toggle('hidden', entries.length === 0);
  listEl.innerHTML = '';

  if (entries.length === 0) {
    const emptyEl = document.createElement('div');
    emptyEl.className = 'site-reading-empty';
    emptyEl.textContent = t('siteReadingModesEmpty');
    listEl.appendChild(emptyEl);
    return;
  }

  const isEn = s.uiLocale === 'en';
  for (const [host, mode] of entries) {
    const row = document.createElement('div');
    row.className = 'site-reading-item';

    const hostSpan = document.createElement('span');
    hostSpan.className = 'site-reading-host';
    hostSpan.textContent = host;

    const controls = document.createElement('div');
    controls.className = 'site-reading-controls';

    const modeSelect = document.createElement('select');
    modeSelect.className = 'mini-select site-reading-select';
    modeSelect.dataset.host = host;
    modeSelect.setAttribute(
      'aria-label',
      isEn ? `Reading Mode for ${host}` : `Chế độ đọc cho ${host}`
    );

    for (const choice of ACTIVE_READING_MODES) {
      const option = document.createElement('option');
      option.value = choice;
      option.textContent = readingModeLabel(choice);
      modeSelect.append(option);
    }
    modeSelect.value = mode;
    modeSelect.addEventListener('change', async () => {
      const nextMode = modeSelect.value;
      if (!isActiveReadingMode(nextMode)) return;
      const next = await setSiteReadingMode(host, nextMode);
      settings = next;
      if (activeSiteState.supported && activeSiteState.hostname === host) {
        activeSiteState = {
          ...activeSiteState,
          readingMode: getReadingModeForHost(next, host)
        };
        renderCurrentSiteBar();
      }
      renderSiteReadingModes(next);
    });

    const resetBtn = document.createElement('button');
    resetBtn.type = 'button';
    resetBtn.className = 'btn btn-xs site-reading-reset-btn';
    resetBtn.dataset.host = host;
    resetBtn.textContent = t('btnResetSiteReadingMode');
    resetBtn.setAttribute(
      'aria-label',
      isEn ? `Reset Reading Mode for ${host}` : `Đặt lại chế độ đọc cho ${host}`
    );
    resetBtn.addEventListener('click', async () => {
      const next = await setSiteReadingMode(host, 'off');
      settings = next;
      if (activeSiteState.supported && activeSiteState.hostname === host) {
        activeSiteState = {
          ...activeSiteState,
          readingMode: getReadingModeForHost(next, host)
        };
        renderCurrentSiteBar();
      }
      renderSiteReadingModes(next);
    });

    controls.append(modeSelect, resetBtn);
    row.append(hostSpan, controls);
    listEl.appendChild(row);
  }
}

function renderSiteBlacklist(s: ExtensionSettings): void {
  const listEl = document.getElementById('site-blacklist-list');
  if (!listEl) return;
  const normalizedHosts = Array.from(
    new Set(
      (s.siteBlacklist || [])
        .map((entry) => normalizeSiteHostname(entry))
        .filter((entry): entry is string => Boolean(entry))
    )
  );
  listEl.innerHTML = '';

  if (normalizedHosts.length === 0) {
    const emptyEl = document.createElement('div');
    emptyEl.className = 'blacklist-empty';
    emptyEl.textContent = t('blacklistEmpty');
    listEl.appendChild(emptyEl);
    return;
  }

  for (const host of normalizedHosts) {
    const row = document.createElement('div');
    row.className = 'blacklist-item';

    const hostSpan = document.createElement('span');
    hostSpan.className = 'blacklist-host';
    hostSpan.textContent = host;

    const removeBtn = document.createElement('button');
    removeBtn.type = 'button';
    removeBtn.className = 'btn btn-xs blacklist-remove-btn';
    removeBtn.dataset.host = host;
    removeBtn.textContent = t('btnRemoveBlacklist');
    removeBtn.addEventListener('click', async () => {
      const next = await setSiteBlacklist(host, false);
      settings = next;
      if (activeSiteState.supported && activeSiteState.hostname) {
        activeSiteState = {
          ...activeSiteState,
          blacklisted: isHostBlacklisted(next, activeSiteState.hostname),
          readingMode: getReadingModeForHost(next, activeSiteState.hostname)
        };
        renderCurrentSiteBar();
      }
      renderSiteBlacklist(next);
    });

    row.append(hostSpan, removeBtn);
    listEl.appendChild(row);
  }
}

function formatSpeechRateLabel(rate: number): string {
  const rounded = Math.round(rate * 100) / 100;
  return `${Number.isInteger(rounded * 10) ? rounded.toFixed(1) : String(rounded)}x`;
}

async function refreshTranslationCacheStats(): Promise<void> {
  const statusEl = document.getElementById('translation-cache-status');
  if (!statusEl) return;
  const res = await chrome.runtime
    .sendMessage({ type: 'GET_PAGE_TRANSLATION_CACHE_STATS' })
    .catch(() => null);
  if (res?.ok && typeof res.count === 'number') {
    const isEn = settings?.uiLocale === 'en';
    statusEl.textContent = isEn
      ? `Cached translations: ${res.count}`
      : `Đã lưu trong bộ nhớ đệm: ${res.count} mục`;
  }
}

function populateSpeechVoiceOptions(s: ExtensionSettings): void {
  const voiceSel = document.getElementById('sel-speech-voice') as HTMLSelectElement | null;
  const hintEl = document.getElementById('speech-voice-hint');
  if (!voiceSel) return;

  const voices = listChineseVoices();
  const desired = (s.speechVoiceURI || '').trim();
  voiceSel.innerHTML = '';

  const autoOpt = document.createElement('option');
  autoOpt.value = '';
  autoOpt.textContent = t('speechVoiceAuto');
  voiceSel.appendChild(autoOpt);

  for (const voice of voices) {
    const opt = document.createElement('option');
    opt.value = voice.voiceURI || voice.name;
    opt.textContent = `${voice.name} (${voice.lang})`;
    voiceSel.appendChild(opt);
  }

  if (desired && !Array.from(voiceSel.options).some((opt) => opt.value === desired)) {
    const savedOpt = document.createElement('option');
    savedOpt.value = desired;
    savedOpt.textContent = desired;
    voiceSel.appendChild(savedOpt);
  }

  voiceSel.value = desired;
  hintEl?.classList.toggle('hidden', voices.length > 0);
}

const FONT_SIZES = [
  { row: 'cardChineseSize', setting: 'cardChineseSize', sizes: [14, 16, 18, 24, 36] },
  { row: 'cardVietnameseSize', setting: 'cardVietnameseSize', sizes: [12, 13, 14, 18, 28] },
  { row: 'ytSize', setting: 'fontSize', sizes: [12, 16, 20, 28, 36] },
  { row: 'pinyin', setting: 'pinyinSize', sizes: [50, 65, 85, 120, 150] },
  { row: 'hanViet', setting: 'hanVietSize', sizes: [50, 65, 85, 120, 150] },
  { row: 'zh', setting: 'zhFontSize', sizes: [12, 15, 18, 24, 32] },
  { row: 'vi', setting: 'viFontSize', sizes: [11, 13, 15, 20, 27] },
  { row: 'gloss', setting: 'glossFontSize', sizes: [9, 10, 11, 14, 18] }
] as const;

function setupFontSizes(): void {
  for (const { row, setting, sizes } of FONT_SIZES) {
    const group = document.getElementById(`font-levels-${row}`)!;
    sizes.forEach((size, index) => {
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = 'A';
      button.style.fontSize = `${12 + index * 3}px`;
      button.addEventListener('click', () => {
        if (setting === 'pinyinSize' || setting === 'hanVietSize') {
          const readingAppearance = normalizeReadingAppearance({ ...settings.readingAppearance, [setting]: size });
          saveSettings({ readingAppearance }).catch(console.warn);
        } else if (setting === 'fontSize') {
          saveSettings({ youtube: { ...settings.youtube, fontSize: size } }).catch(console.warn);
        } else {
          saveSettings({ [setting]: size }).catch(console.warn);
        }
      });
      group.append(button);
    });
  }
  syncFontSizes(settings);
}

function syncFontSizes(current: ExtensionSettings): void {
  const en = current.uiLocale === 'en';
  const levels = en
    ? ['Very small', 'Small', 'Medium', 'Large', 'Very large']
    : ['Rất nhỏ', 'Nhỏ', 'Vừa', 'Lớn', 'Rất lớn'];
  document.documentElement.style.setProperty(
    '--seg-gloss-size',
    `${current.glossFontSize || 11}px`
  );
  for (const { row, setting, sizes } of FONT_SIZES) {
    const group = document.getElementById(`font-levels-${row}`);
    const relative = setting === 'pinyinSize' || setting === 'hanVietSize';
    const currentVal = relative ? normalizeReadingAppearance(current.readingAppearance)[setting]
      : setting === 'fontSize' ? current.youtube?.fontSize ?? 20
      : current[setting] ?? DEFAULT_SETTINGS[setting] ?? sizes[2];
    // Highlight the nearest preset without rewriting a saved custom size.
    const active = [...sizes].reduce((closest, size) =>
      Math.abs(size - currentVal) < Math.abs(closest - currentVal) ? size : closest
    );
    group?.querySelectorAll('button').forEach((button, index) => {
      const label = `${levels[index]} (${sizes[index]}${relative ? '%' : ' px'})`;
      button.title = label;
      button.setAttribute('aria-label', label);
      button.setAttribute('aria-pressed', String(sizes[index] === active));
    });
  }
}

export function sortNotebooksForPicker(
  notebooks: readonly SavedNotebookInfo[],
  locale: string
): SavedNotebookInfo[] {
  const alphabetical = new Intl.Collator(locale === 'en' ? 'en' : 'vi', {
    sensitivity: 'base', numeric: true
  });
  return [...notebooks].sort((first, second) => alphabetical.compare(first.title, second.title));
}

function syncPresetSelectValue(selectEl: HTMLSelectElement, numericValue: number): void {
  const strVal = String(numericValue);
  const hasMatch = Array.from(selectEl.options).some((opt) => opt.value === strVal);
  selectEl.value = hasMatch ? strVal : 'custom';
}

function syncModelSelectOptions(
  selectEl: HTMLSelectElement,
  models: string[],
  selectedValue: string,
  extraBottomOption?: { value: string; label: string }
): void {
  const merged = models;
  selectEl.innerHTML = '';
  for (const m of merged) {
    const opt = document.createElement('option');
    opt.value = m;
    opt.textContent = m;
    selectEl.appendChild(opt);
  }
  if (extraBottomOption) {
    const extraOpt = document.createElement('option');
    extraOpt.value = extraBottomOption.value;
    extraOpt.textContent = extraBottomOption.label;
    selectEl.appendChild(extraOpt);
  }
  selectEl.value = selectedValue;
}

function populateSettingsForm(s: ExtensionSettings): void {
  const modelPool = GEMINI_MODELS;
  document.getElementById('model-warning')!.textContent =
    !modelPool.includes(s.liveModel) ||
    (s.fallbackLiveModel !== 'none' && !modelPool.includes(s.fallbackLiveModel))
      ? 'Unsupported saved model. Choose Gemini Flash Lite or Gemma before use.' : '';

  syncModelSelectOptions(
    document.getElementById('sel-live-model') as HTMLSelectElement,
    modelPool,
    s.liveModel || 'gemma-4-31b-it'
  );
  syncModelSelectOptions(
    document.getElementById('sel-fallback-model') as HTMLSelectElement,
    modelPool,
    s.fallbackLiveModel || 'gemini-3.1-flash-lite',
    {
      value: 'none',
      label: s.uiLocale === 'en' ? 'Google Translate only' : 'Chỉ Google Translate'
    }
  );

  const srcLang = s.sourceLang || 'zh-TW';
  (document.getElementById('sel-source-lang') as HTMLSelectElement).value = srcLang;
  (document.getElementById('sel-target-lang') as HTMLSelectElement).value = s.targetLang || 'vi';

  const isChineseOrAuto = srcLang.startsWith('zh') || srcLang === 'auto';
  chineseSettingsGroupEl.classList.toggle('hidden', !isChineseOrAuto);
  rowShowInlineGlossEl?.classList.toggle('hidden', !isChineseOrAuto);

  renderKeys(s);
  const pageModeSel = document.getElementById(
    'sel-page-translation-mode'
  ) as HTMLSelectElement | null;
  if (pageModeSel) {
    pageModeSel.value = s.pageTranslationMode ?? 'auto_local';
    const consent = document.querySelector<HTMLInputElement>('#page-online-consent')!;
    consent.disabled = pageModeSel.value === 'local_only';
    consent.checked = !consent.disabled && s.pageOnlineConsent === true;
  }
  const cacheChk = document.getElementById('chk-page-translation-cache') as HTMLInputElement | null;
  if (cacheChk) cacheChk.checked = Boolean(s.pageTranslationCacheEnabled);
  const webLearningChk = document.getElementById(
    'chk-web-learning-enabled'
  ) as HTMLInputElement | null;
  renderReadingAppearance(s);
  if (webLearningChk) webLearningChk.checked = s.webLearningEnabled !== false;
  const sentenceShortcut = document.querySelector<HTMLSelectElement>('#sentence-shortcut');
  if (sentenceShortcut) sentenceShortcut.value = s.sentenceShortcut ?? 'alt_shift';
  const webHoverChk = document.getElementById('chk-web-hover-lookup') as HTMLInputElement | null;
  if (webHoverChk) webHoverChk.checked = s.webHoverLookupEnabled !== false;
  const cardWidth = document.querySelector<HTMLInputElement | HTMLSelectElement>('#cardWidth');
  if (cardWidth) cardWidth.value = String(s.cardWidth ?? 390);
  const cardIconSize = document.querySelector<HTMLInputElement | HTMLSelectElement>('#cardIconSize');
  if (cardIconSize) cardIconSize.value = String(s.cardIconSize ?? 34);
  const cardTheme = document.querySelector<HTMLInputElement | HTMLSelectElement>('#cardTheme');
  if (cardTheme) cardTheme.value = String(s.cardTheme ?? 'system');
  const webSelChk = document.getElementById('chk-web-selection-lookup') as HTMLInputElement | null;
  if (webSelChk) webSelChk.checked = s.webSelectionLookupEnabled !== false;
  const settingsUrlChk = document.getElementById(
    'chk-settings-vocab-capture-url'
  ) as HTMLInputElement | null;
  if (settingsUrlChk) settingsUrlChk.checked = Boolean(s.vocabCaptureSourceUrl);
  renderSiteReadingModes(s);
  renderSiteBlacklist(s);

  const speechLangSel = document.getElementById('sel-speech-lang') as HTMLSelectElement | null;
  if (speechLangSel) speechLangSel.value = s.speechLang === 'zh-CN' ? 'zh-CN' : 'zh-TW';
  populateSpeechVoiceOptions(s);
  const speechRate = typeof s.speechRate === 'number' && Number.isFinite(s.speechRate)
    ? Math.min(2, Math.max(0.5, s.speechRate))
    : 1.0;
  const speechRateRng = document.getElementById('rng-speech-rate') as HTMLInputElement | null;
  const speechRateLbl = document.getElementById('lbl-speech-rate');
  if (speechRateRng) speechRateRng.value = String(speechRate);
  if (speechRateLbl) speechRateLbl.textContent = formatSpeechRateLabel(speechRate);
  (document.getElementById('inp-groq-api-key') as HTMLInputElement).placeholder = s.groqApiKey ? 'Saved ••••' : 'Groq API key';
  (document.getElementById('sel-translation-mode') as HTMLSelectElement).value =
    s.translationMode === 'gemini_only' ? 'hybrid' : s.translationMode;
  geminiGroupEl.classList.remove('hidden');
  advancedAiGroupEl.classList.remove('hidden');

  (document.getElementById('inp-meeting-context') as HTMLInputElement).value =
    s.meetingContext || '';
  (document.getElementById('chk-hide-native') as HTMLInputElement).checked = s.hideNativeCaptions;
  (document.getElementById('chk-show-floating') as HTMLInputElement).checked = s.showFloatingBox;
  (document.getElementById('chk-show-speaker') as HTMLInputElement).checked =
    Boolean(s.showSpeakerInOverlay);

  const chkSentenceTrans = document.getElementById('chk-show-sentence-trans') as HTMLInputElement | null;
  if (chkSentenceTrans) chkSentenceTrans.checked = s.showSentenceTranslation !== false;
  const chkInlineGloss = document.getElementById('chk-show-inline-gloss') as HTMLInputElement | null;
  if (chkInlineGloss) chkInlineGloss.checked = s.showInlineGloss !== false;
  (document.getElementById('sel-word-lookup') as HTMLSelectElement).value = s.wordLookupMode;
  (document.getElementById('sel-pinyin-pos') as HTMLSelectElement).value =
    s.pinyinPosition || 'above';

  const gapPx = s.wordGapPx ?? 11;
  (document.getElementById('rng-word-gap') as HTMLInputElement).value = String(gapPx);
  (document.getElementById('lbl-word-gap') as HTMLSpanElement).textContent = String(gapPx);

  const clauseGap = s.clauseGapPx ?? 22;
  (document.getElementById('rng-clause-gap') as HTMLInputElement).value = String(clauseGap);
  (document.getElementById('lbl-clause-gap') as HTMLSpanElement).textContent = String(clauseGap);

  const minUnits = s.minBlockUnits ?? 12;
  (document.getElementById('rng-min-units') as HTMLInputElement).value = String(
    Math.min(60, minUnits)
  );
  (document.getElementById('inp-min-units') as HTMLInputElement).value = String(minUnits);

  (document.getElementById('sel-sentences-per-block') as HTMLSelectElement).value = String(
    s.sentencesPerBlock ?? 2
  );

  const hideVal = s.hidePinyinThreshold ?? 150;
  (document.getElementById('rng-hide-pinyin') as HTMLInputElement).value = String(hideVal);
  (document.getElementById('inp-hide-pinyin') as HTMLInputElement).value = String(hideVal);
  syncPresetSelectValue(
    document.getElementById('sel-hide-pinyin-preset') as HTMLSelectElement,
    hideVal
  );

  const hideLookupVal = s.hideLookupThreshold ?? 150;
  (document.getElementById('rng-hide-lookup') as HTMLInputElement).value = String(hideLookupVal);
  (document.getElementById('inp-hide-lookup') as HTMLInputElement).value = String(hideLookupVal);
  syncPresetSelectValue(
    document.getElementById('sel-hide-lookup-preset') as HTMLSelectElement,
    hideLookupVal
  );
  document
    .getElementById('hide-lookup-threshold-block')
    ?.classList.toggle('hidden', s.showInlineGloss === false);
  document
    .getElementById('row-gloss-font-size')
    ?.classList.toggle('hidden', !isChineseOrAuto || s.showInlineGloss === false);

  const enableLvlColor = s.enableLevelColor !== false;
  (document.getElementById('chk-enable-level-color') as HTMLInputElement).checked = enableLvlColor;
  document.getElementById('high-level-threshold-wrap')?.classList.toggle('hidden', !enableLvlColor);
  document
    .getElementById('row-high-color')
    ?.classList.toggle('hidden', !isChineseOrAuto || !enableLvlColor);

  const highVal = s.highLevelThreshold ?? 600;
  (document.getElementById('rng-high-level') as HTMLInputElement).value = String(highVal);
  (document.getElementById('inp-high-level') as HTMLInputElement).value = String(highVal);

  syncFontSizes(s);
  (document.getElementById('inp-pinyin-color') as HTMLInputElement).value =
    s.pinyinColor || s.zhColor;
  (document.getElementById('inp-zh-color') as HTMLInputElement).value = s.zhColor || '#ffffff';
  (document.getElementById('inp-high-color') as HTMLInputElement).value =
    s.highLevelColor || '#fbbf24';
  (document.getElementById('inp-vi-color') as HTMLInputElement).value = s.viColor || '#cbd5e1';
  (document.getElementById('inp-bg-color') as HTMLInputElement).value =
    s.overlayBgColor || '#0f172a';

  renderView(s);
  const op = s.overlayOpacity ?? 0.88;
  (document.getElementById('inp-opacity') as HTMLInputElement).value = String(op);
  (document.getElementById('lbl-opacity') as HTMLSpanElement).textContent = `${Math.round(
    op * 100
  )}%`;
  (document.getElementById('inp-box-height') as HTMLInputElement).value = String(
    s.overlayHeight || DEFAULT_OVERLAY_HEIGHT
  );

  savedNotebookGroupEl.classList.remove('hidden');
  (document.getElementById('inp-default-notebook-url') as HTMLInputElement).value =
    s.defaultNotebookUrl || '';
  document
    .getElementById('default-nb-guide')
    ?.classList.toggle('hidden', isValidNotebookLMUrl(s.defaultNotebookUrl || ''));
  (document.getElementById('chk-export-translation') as HTMLInputElement).checked =
    s.exportIncludeTranslation !== false;
  (document.getElementById('chk-export-pinyin') as HTMLInputElement).checked = Boolean(
    s.exportIncludePinyin
  );

  const savedSel = document.getElementById('sel-saved-notebooks') as HTMLSelectElement;
  const notebooks = sortNotebooksForPicker(s.savedNotebooks || [], s.uiLocale);
  const isEn = s.uiLocale === 'en';
  savedSel.innerHTML = '';
  const placeholderOpt = document.createElement('option');
  placeholderOpt.value = '';
  placeholderOpt.textContent =
    notebooks.length > 0
      ? isEn
        ? '-- Select one of your Notebooks --'
        : '-- Chọn một Notebook của bạn --'
      : isEn
      ? '-- Open notebook.google.com once to auto-list --'
      : '-- Mở notebook.google.com 1 lần để tự lấy danh sách --';
  savedSel.appendChild(placeholderOpt);

  for (const nb of notebooks) {
    const opt = document.createElement('option');
    opt.value = nb.url;
    opt.textContent = nb.title;
    savedSel.appendChild(opt);
  }
  savedSel.value = notebooks.some((nb) => nb.url === s.defaultNotebookUrl)
    ? s.defaultNotebookUrl
    : '';
}

function renderAll(): void {
  updateHeaderMeta();
  updateLiveStatusBar();
  updateExportButtonsState();
  renderTranscript(true);
  const viewed = getViewedSession();
  if (viewed?.aiSummary) {
    summaryBoxEl.classList.remove('hidden');
    summaryBoxEl.textContent = viewed.aiSummary;
  } else {
    summaryBoxEl.classList.add('hidden');
  }
}

function updateHeaderMeta(): void {
  const count = activeLiveSession?.segments.length || 0;
  badgeCountEl.textContent = String(count);
}

/**
 * Incrementally reconciles reading blocks in `#transcript-list` keyed by `data-group-id`
 * so live updates NEVER wipe existing DOM cards or steal keyboard focus from Copy/Explain buttons!
 */
function renderTranscript(forceRebuild = false): void {
  const viewed = getViewedSession();
  const segments = viewed?.segments || [];
  const blocks = groupSegmentsForReading(segments);
  const filtered = searchQuery
    ? blocks.filter(
        (b) =>
          b.sourceText.toLowerCase().includes(searchQuery) ||
          b.translatedText.toLowerCase().includes(searchQuery) ||
          b.speaker.toLowerCase().includes(searchQuery)
      )
    : blocks;

  const emptyStateEl = document.getElementById('transcript-empty-state') as HTMLDivElement | null;
  const emptyTextEl = document.getElementById('transcript-empty-text') as HTMLParagraphElement | null;

  if (filtered.length === 0) {
    // Remove any existing cards while preserving `#transcript-empty-state`
    Array.from(listEl.querySelectorAll('.seg-card')).forEach((el) => el.remove());
    if (emptyStateEl) {
      emptyStateEl.classList.remove('hidden');
      if (emptyTextEl) {
        emptyTextEl.textContent = searchQuery ? t('emptySearch') : t('emptyTranscript');
      }
    }
    return;
  }

  emptyStateEl?.classList.add('hidden');

  if (forceRebuild) {
    Array.from(listEl.querySelectorAll('.seg-card')).forEach((el) => el.remove());
  }

  const existingById = new Map<string, HTMLElement>();
  listEl.querySelectorAll<HTMLElement>('.seg-card[data-group-id]').forEach((el) => {
    const id = el.dataset.groupId;
    if (id) existingById.set(id, el);
  });

  const keepIds = new Set(filtered.map((b) => b.groupId));
  for (const [id, el] of existingById.entries()) {
    if (!keepIds.has(id)) {
      el.remove();
      existingById.delete(id);
    }
  }

  filtered.forEach((block, idx) => {
    const existing = existingById.get(block.groupId);
    if (existing) {
      patchReadingBlockCard(existing, block);
    } else {
      const card = buildReadingBlockCard(block, idx, filtered);
      listEl.appendChild(card);
    }
  });

  if (autoScroll && !searchQuery && selectedTranscriptSessionId === 'live') {
    listEl.scrollTop = listEl.scrollHeight;
  }
}

function renderBlockBodyContent(bodyEl: HTMLElement, block: ReadingBlock): void {
  const previousSource = bodyEl.firstElementChild;
  let source: HTMLElement;

  const isChinese = /[\u4e00-\u9fff]/.test(block.sourceText) && !/[\u3040-\u30ff]/.test(block.sourceText);
  if (isChinese) {
    const zhTokensEl = document.createElement('div');
    zhTokensEl.className = 'seg-zh-tokens';
    zhTokensEl.style.columnGap = `${Math.max(4, Math.round((settings.wordGapPx ?? 11) * 0.75))}px`;
    const tokens = analyzeChineseSentence(block.sourceText);
    const targetLang = settings.targetLang || 'vi';
    let lineHasGloss = false;

    for (const tok of tokens) {
      if (!tok.isChineseWord) {
        const p = document.createElement('span');
        p.textContent = tok.surface;
        zhTokensEl.appendChild(p);
        continue;
      }
      const st = evaluateTokenVisualStyle(tok, settings, EMPTY_SET, EMPTY_SET);
      const tEl = document.createElement('span');
      tEl.className = `seg-token ${st.colorType === 'high' ? 'high' : ''}`;
      if (st.colorType === 'high') tEl.style.color = settings.highLevelColor;
      captionReadings.append(tEl, tok, settings, st.showPinyin, 'seg');
      if (settings.sourceLang === 'auto' || settings.sourceLang.startsWith('zh')) {
        markLookupToken(tEl, tok.surface, tok.pinyin, settings.wordLookupMode, st.showLookup);
      }
      const hz = document.createElement('span');
      hz.className = 'seg-hz';
      hz.textContent = tok.surface;
      tEl.appendChild(hz);

      if (st.showInlineGloss) {
        lineHasGloss = true;
        tEl.classList.add('has-word-gloss');
        const gKey = glossItemKey(tok.surface, tok.pinyin);
        tEl.dataset.glossKey = gKey;
        const glossEl = document.createElement('span');
        glossEl.className = 'seg-gloss';
        const cached = sidepanelGloss.getCached(tok.surface, tok.pinyin, targetLang);
        if (cached !== undefined) {
          glossEl.textContent = cached;
        } else {
          sidepanelGloss.request(tok.surface, tok.pinyin, targetLang, (gloss) => {
            applySidepanelResolvedGloss(gKey, gloss);
          });
        }
        tEl.appendChild(glossEl);
      }
      zhTokensEl.appendChild(tEl);
    }
    if (lineHasGloss) zhTokensEl.classList.add('has-gloss');
    source = zhTokensEl;
  } else {
    const srcEl = document.createElement('div');
    srcEl.style.fontSize = '14px';
    srcEl.style.color = '#334155';
    srcEl.style.lineHeight = '1.5';
    srcEl.textContent = block.sourceText;
    source = srcEl;
  }

  if (previousSource?.classList.contains('seg-zh-tokens') && source.classList.contains('seg-zh-tokens')) {
    // A live reading block can grow without changing the words already on screen.
    previousSource.className = source.className;
    const previousTokens = Array.from(previousSource.children) as HTMLElement[];
    const nextTokens = Array.from(source.children) as HTMLElement[];
    let prefix = 0;
    while (prefix < previousTokens.length && prefix < nextTokens.length) {
      const oldToken = previousTokens[prefix];
      const newToken = nextTokens[prefix];
      const oldHz = oldToken.querySelector('.seg-hz');
      const newHz = newToken.querySelector('.seg-hz');
      if (!oldHz && !newHz) {
        if (oldToken.className !== newToken.className || oldToken.textContent !== newToken.textContent) break;
      } else if (
        oldToken.className !== newToken.className ||
        oldHz?.textContent !== newHz?.textContent ||
        oldToken.querySelector('.seg-py')?.textContent !== newToken.querySelector('.seg-py')?.textContent ||
        oldToken.dataset.lookupWord !== newToken.dataset.lookupWord ||
        oldToken.dataset.lookupPinyin !== newToken.dataset.lookupPinyin ||
        oldToken.dataset.captionWord !== newToken.dataset.captionWord ||
        oldToken.dataset.glossKey !== newToken.dataset.glossKey
      ) {
        break;
      } else {
        const oldGloss = oldToken.querySelector<HTMLElement>('.seg-gloss');
        const newGloss = newToken.querySelector<HTMLElement>('.seg-gloss');
        if (oldGloss && newGloss && !oldGloss.textContent && newGloss.textContent) {
          oldGloss.textContent = newGloss.textContent;
        }
      }
      prefix += 1;
    }
    previousTokens.slice(prefix).forEach((token) => token.remove());
    previousSource.append(...nextTokens.slice(prefix));
  } else if (previousSource) {
    previousSource.replaceWith(source);
  } else {
    bodyEl.appendChild(source);
  }

  let translation = bodyEl.querySelector<HTMLElement>('.seg-vi');
  if (!translation) {
    translation = document.createElement('div');
    translation.className = 'seg-vi';
    bodyEl.appendChild(translation);
  }
  updateBlockTranslation(translation, block);
}

function applySidepanelResolvedGloss(glossKey: string, gloss: string): void {
  listEl.querySelectorAll<HTMLElement>('.seg-token[data-gloss-key]').forEach((tEl) => {
    if (tEl.dataset.glossKey !== glossKey) return;
    const glossEl = tEl.querySelector<HTMLElement>('.seg-gloss');
    if (glossEl) glossEl.textContent = gloss;
  });
}

function updateBlockTranslation(translationEl: HTMLElement, block: ReadingBlock): void {
  translationEl.classList.toggle('hidden', settings.showSentenceTranslation === false);
  translationEl.textContent = block.translatedText ||
    (block.segments.some((seg) => seg.status === 'error') ? t('translationUnavailable') : '...');
}

function patchReadingBlockCard(card: HTMLElement, block: ReadingBlock): void {
  const sig = `${block.sourceText}||${block.translatedText}||${block.segments.some((seg) => seg.status === 'error')}`;
  if (card.dataset.contentSig !== sig) {
    const bodyEl = card.querySelector<HTMLElement>('.seg-body');
    if (bodyEl && card.dataset.copySource !== block.sourceText) {
      renderBlockBodyContent(bodyEl, block);
    } else {
      // Keep dictionary anchors and keyboard focus when only the translation changes.
      const translationEl = bodyEl?.querySelector<HTMLElement>('.seg-vi');
      if (translationEl) updateBlockTranslation(translationEl, block);
    }
    card.dataset.contentSig = sig;
    card.dataset.copySource = block.sourceText;
    card.dataset.copyTrans = block.translatedText;
  }

  const exp = explanations.get(block.groupId);
  let expEl = card.querySelector<HTMLElement>('.seg-explain');
  if (exp) {
    if (!expEl) {
      expEl = document.createElement('div');
      expEl.className = 'seg-explain';
      card.appendChild(expEl);
    }
    expEl.textContent = exp;
  } else if (expEl) {
    expEl.remove();
  }
}

function buildReadingBlockCard(
  block: ReadingBlock,
  idx: number,
  allVisible: ReadingBlock[]
): HTMLElement {
  const card = document.createElement('div');
  card.className = 'seg-card';
  card.dataset.groupId = block.groupId;
  card.dataset.contentSig = `${block.sourceText}||${block.translatedText}||${block.segments.some((seg) => seg.status === 'error')}`;
  card.dataset.copySource = block.sourceText;
  card.dataset.copyTrans = block.translatedText;

  const top = document.createElement('div');
  top.className = 'seg-top';

  const leftMeta = document.createElement('span');
  const timeStr = formatClockTime(block.timestamp);
  leftMeta.innerHTML = `<span class="seg-speaker">${escapeHtml(block.speaker)}</span> • ${timeStr}`;

  const actions = document.createElement('div');
  actions.className = 'seg-actions';

  const copyBtn = document.createElement('button');
  copyBtn.type = 'button';
  copyBtn.className = 'mini-btn';
  copyBtn.textContent = t('btnCopy');
  copyBtn.addEventListener('click', async () => {
    const src = card.dataset.copySource || block.sourceText;
    const tr = card.dataset.copyTrans || block.translatedText;
    const ok = await safeCopyText(`${src}\n${tr}`);
    if (ok) {
      copyBtn.textContent = t('btnCopied');
      setTimeout(() => {
        copyBtn.textContent = t('btnCopy');
      }, 1200);
    } else {
      copyBtn.textContent = t('btnCopyFail');
    }
  });

  const explainBtn = document.createElement('button');
  explainBtn.type = 'button';
  explainBtn.className = 'mini-btn';
  explainBtn.textContent = t('btnExplain');
  explainBtn.addEventListener('click', async () => {
    explainBtn.disabled = true;
    explainBtn.textContent = '...';
    const ctx = allVisible
      .slice(Math.max(0, idx - 2), idx + 1)
      .map((s) => `${s.speaker}: ${s.sourceText}`)
      .join('\n');
    try {
      const res = await chrome.runtime.sendMessage({
        type: 'EXPLAIN_SEGMENT',
        segmentId: block.groupId,
        sourceText: card.dataset.copySource || block.sourceText,
        contextText: ctx
      });
      if (!res?.ok) throw new Error(res?.error || 'Error');
      explanations.set(block.groupId, res.explanation);
      patchReadingBlockCard(card, block);
    } catch (err) {
      explanations.set(
        block.groupId,
        `Error: ${err instanceof Error ? err.message : String(err)}`
      );
      patchReadingBlockCard(card, block);
    } finally {
      explainBtn.disabled = false;
      explainBtn.textContent = t('btnExplain');
    }
  });

  actions.append(copyBtn, explainBtn);
  top.append(leftMeta, actions);
  card.appendChild(top);

  const bodyEl = document.createElement('div');
  bodyEl.className = 'seg-body';
  renderBlockBodyContent(bodyEl, block);
  card.appendChild(bodyEl);

  const exp = explanations.get(block.groupId);
  if (exp) {
    const expEl = document.createElement('div');
    expEl.className = 'seg-explain';
    expEl.textContent = exp;
    card.appendChild(expEl);
  }

  return card;
}

function showExportStatus(msg: string, isWarn = false): void {
  exportStatusEl.textContent = msg;
  exportStatusEl.className = `status-note ${isWarn ? 'warn' : ''}`;
}

function downloadBlobFile(filename: string, content: string, mimeType: string): void {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

function downloadTextFile(filename: string, content: string): void {
  downloadBlobFile(filename, content, 'text/plain;charset=utf-8');
}

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

if (typeof chrome !== 'undefined' && chrome.storage?.local) {
  initSidePanel().catch((err) => console.error('SidePanel init error:', err));
}

const keyActivity = new Map<string, Extract<RuntimeMessage, { type: 'AI_KEY_STATUS' }>>();

function updateKeyActivity() {
  document.querySelectorAll<HTMLElement>('#key-list [data-key-id]').forEach(label => {
    const state = keyActivity.get(label.dataset.keyId!);
    if (!state || (state.until && state.until <= Date.now())) {
      label.textContent = ' · Standby';
      return;
    }
    const status = state.status === 0 ? 'Active' : state.status === 200 ? 'Last used'
      : [401, 403].includes(state.status) ? 'Check key and permissions'
      : state.status === 429 ? 'Quota cooldown' : state.status === 503 ? 'Overloaded'
      : 'Request interrupted';
    label.textContent = ' · ' + status + ' · ' + state.model;
  });
}

const keyResults = new Map<string, string>();

async function persistKeys(keys: GeminiKey[]): Promise<boolean> {
  const status = document.getElementById('key-test-result')!;
  try {
    settings = await saveSettings({ geminiKeys: keys });
    renderKeys(settings);
    status.textContent = 'Saved';
    return true;
  } catch {
    status.textContent = 'Storage error. Changes were not saved. Retry.';
    if (settings) renderKeys(settings);
    return false;
  }
}

async function checkKey(keyId: string): Promise<void> {
  if (!settings?.geminiKeys?.some(key => key.id === keyId && key.enabled)) return;
  if (keyResults.get(keyId) === 'Testing…') return;
  const model = (document.getElementById('sel-live-model') as HTMLSelectElement).value;
  if (!GEMINI_MODELS.includes(model)) return;
  keyResults.set(keyId, 'Testing…');
  renderKeys(settings);
  try {
    const result = await chrome.runtime.sendMessage({ type: 'TEST_GEMINI_KEY', keyId, model });
    const outcome = result.ok ? 'OK' : result.error;
    keyResults.set(keyId, `${model} · ${result.latencyMs} ms · ${outcome}`);
  } catch {
    keyResults.set(keyId, 'Connection failed. Retry.');
  }
  renderKeys(settings);
}

function renderKeys(current: ExtensionSettings): void {
  const list = document.getElementById('key-list')!;
  list.replaceChildren();
  const keys = current.geminiKeys ?? [];
  keys.forEach((key, index) => {
    const row = document.createElement('div');
    const name = document.createElement('input');
    name.setAttribute('aria-label', 'Key name');
    name.value = key.name;
    const update = (fields: Partial<GeminiKey>) =>
      persistKeys(keys.map(item => item.id === key.id ? { ...item, ...fields } : item));
    name.onchange = () => update({ name: name.value.trim() || key.name });
    row.append(name, ' •••• Saved · ', key.enabled ? keyResults.get(key.id) ?? 'Untested' : 'Disabled');
    if (key.enabled) {
      const activity = document.createElement('span');
      activity.dataset.keyId = key.id;
      row.append(activity);
    }
    const controls = document.createElement('div');
    function button(label: string, action: () => void, disabled = false) {
      const element = document.createElement('button');
      element.className = 'btn btn-sm';
      element.type = 'button';
      element.textContent = label;
      element.disabled = disabled;
      element.onclick = action;
      controls.append(element);
    }
    const move = (offset: number) => {
      const reordered = [...keys];
      reordered.splice(index, 1);
      reordered.splice(index + offset, 0, key);
      void persistKeys(reordered);
    };
    button('Test', () => checkKey(key.id), !key.enabled);
    button('↑', () => move(-1), !index);
    button('↓', () => move(1), index === keys.length - 1);
    button(key.enabled ? 'Disable' : 'Enable', () => update({ enabled: !key.enabled }));
    button('Remove', () => persistKeys(keys.filter(item => item.id !== key.id)));
    row.append(controls);
    list.append(row);
  });
  updateKeyActivity();
}

function setupSettingsSearch(): void {
  const search = document.querySelector<HTMLInputElement>('#settings-search')!;
  const groups = document.querySelectorAll<HTMLDetailsElement>('#tab-settings > details');
  const previous = new Map<HTMLDetailsElement, boolean>();
  let beforeSearch: string | undefined;
  for (const group of groups) {
    group.addEventListener('toggle', () => {
      if (!group.open || group.hasAttribute('data-basic') || search.value.trim()) return;
      for (const other of groups) if (other !== group && !other.hasAttribute('data-basic')) other.open = false;
    });
  }
  const fold = (text: string) => text.toLowerCase().normalize('NFD').replace(/[\p{M}]/gu, '').replaceAll('đ', 'd');
  search.oninput = () => {
    const query = fold(search.value.trim());
    // Search across views without exposing several sets of controls at once.
    if (query) beforeSearch ??= readingView;
    const matches = new Set<string>();
    if (query) {
      for (const section of document.querySelectorAll<HTMLElement>('[data-settings-view], .reading-tabs button')) {
        if (fold(section.textContent || '').includes(query)) {
          matches.add(section.dataset.settingsView ?? section.dataset.view!);
        }
      }
    }
    const view = matches.size === 1 ? [...matches][0] : beforeSearch;
    if (view && view !== readingView) {
      readingView = view;
      renderView(settings);
    }
    if (!query) beforeSearch = undefined;
    for (const group of groups) {
      group.hidden = !fold(group.textContent || '').includes(query);
      for (const section of [group, ...group.querySelectorAll<HTMLDetailsElement>('details')]) {
        if (!query) {
          section.open = previous.get(section) ?? section.open;
          previous.delete(section);
        } else {
          if (!previous.has(section)) previous.set(section, section.open);
          section.open = !group.hidden && fold(section.textContent || '').includes(query);
        }
      }
    }
    document.getElementById('settings-empty')!.hidden = [...groups].some(group => !group.hidden);
  };
}

function setupPreferenceActions(): void {
  document.getElementById('manage-history')!.onclick = () => {
    document.querySelector<HTMLButtonElement>('[data-top-tab="translate"]')!.click();
    const history = document.querySelector<HTMLDetailsElement>('#translation-history')!;
    history.open = true;
    history.querySelector('summary')!.focus();
  };
  const known = document.querySelector<HTMLDetailsElement>('#known-settings')!;
  known.ontoggle = () => {
    if (known.open) void renderKnownSettings();
  };

  document.getElementById('reset-card')!.onclick = () => {
    const { cardWidth, cardIconSize, cardChineseSize, cardVietnameseSize, cardTheme } = DEFAULT_SETTINGS;
    saveSettings({ cardWidth, cardIconSize, cardChineseSize, cardVietnameseSize, cardTheme }).catch(console.warn);
  };
  document.getElementById('reset-annotations')!.onclick = () => {
    // Keep proficiency and known-word filters when restoring visual preferences.
    const readingAppearance = normalizeReadingAppearance({
      ...settings.readingAppearance, pinyinSize: 67, hanVietSize: 67,
      pinyinColor: '', hanVietColor: '', highlightOpacity: 0
    });
    saveSettings({ readingAppearance, pinyinColor: undefined, highLevelColor: DEFAULT_SETTINGS.highLevelColor }).catch(console.warn);
  };
  setupReadingViews();
  document.getElementById('tab-settings')!.oninput = event => {
    previewAppearance();
    const input = event.target;
    if (input instanceof HTMLInputElement && input.type === 'color' && input.dataset.readingPref) {
      const preview = document.querySelectorAll<HTMLElement>('#appearance-preview span');
      preview[input.id === 'inp-pinyin-color' ? 0 : 1].style.color = input.value;
    }
  };
}

function previewAppearance(): void {
  const preview = document.querySelector<HTMLElement>('#appearance-preview')!;
  const [pinyin, chinese, hanViet, vietnamese] = preview.querySelectorAll<HTMLElement>('span,strong');
  const value = (id: string) => document.querySelector<HTMLInputElement>('#' + id)!.value;
  const pref = (name: string) => document.querySelector<HTMLInputElement>(`[data-reading-pref="${name}"]`)!.value;
  preview.dataset.view = readingView;
  pinyin.hidden = !document.querySelector<HTMLInputElement>('#view-py')!.checked;
  hanViet.hidden = !document.querySelector<HTMLInputElement>('#view-hv')!.checked;
  vietnamese.hidden = readingView === 'web';
  const prefs = normalizeReadingAppearance(settings.readingAppearance);
  preview.style.colorScheme = value('cardTheme') === 'system' ? 'light dark' : value('cardTheme');
  preview.style.width = value('cardWidth') + 'px';
  const base = readingView === 'youtube' ? settings.youtube?.fontSize ?? 20
    : readingView === 'meet' ? settings.zhFontSize
    : readingView === 'card' ? settings.cardChineseSize ?? 18 : 18;
  preview.style.fontSize = base + 'px';
  const translationSize = readingView === 'youtube' ? Math.round(base * 0.9)
    : readingView === 'meet' ? settings.viFontSize
    : readingView === 'card' ? settings.cardVietnameseSize ?? 14 : 14;
  vietnamese.style.fontSize = translationSize + 'px';
  pinyin.style.fontSize = prefs.pinyinSize + '%';
  hanViet.style.fontSize = prefs.hanVietSize + '%';
  pinyin.style.color = settings.pinyinColor || 'inherit';
  hanViet.style.color = settings.readingAppearance?.hanVietColor || 'inherit';
  chinese.style.background = `color-mix(in srgb, ${value('inp-high-color')} ${pref('highlightOpacity')}%, transparent)`;
}

async function renderKnownSettings(word?: string): Promise<void> {
  const list = document.getElementById('known-settings-list')!;
  try {
    const result = await chrome.runtime.sendMessage(word
      ? { type: 'KNOWN_WORD_SET', word, known: false }
      : { type: 'KNOWN_WORDS_LIST' });
    if (!result?.ok) throw new Error();
    list.textContent = result.words.length ? '' : t('knownEmpty');
    for (const entry of result.words) {
      const button = document.createElement('button');
      button.className = 'btn btn-secondary btn-xs';
      button.textContent = t('unmarkKnown') + ' · ' + entry;
      button.onclick = () => void renderKnownSettings(entry);
      list.append(button);
    }
  } catch {
    list.textContent = t('knownError');
  }
}



function renderView(s: ExtensionSettings): void {
  for (const section of document.querySelectorAll<HTMLElement>('[data-settings-view]')) {
    section.hidden = section.dataset.settingsView !== readingView;
  }
  const py = document.querySelector<HTMLInputElement>('#view-py')!;
  const hv = document.querySelector<HTMLInputElement>('#view-hv')!;
  const prefs = s.readingAppearance;
  const mode = activeSiteState.readingMode;
  const yt = s.youtube;
  const views: Record<string, boolean[]> = {
    web: [/^(pinyin|both)/.test(mode), /^(han_viet|both)/.test(mode)],
    card: [s.cardPinyin !== false, s.cardHanViet !== false],
    panel: [!!prefs?.translatePinyin, !!prefs?.translateHanViet],
    youtube: [yt?.pinyin ?? true, !!yt?.hanViet],
    meet: [s.showPinyin, !!prefs?.captionHanViet]
  };
  [py.checked, hv.checked] = views[readingView];
  py.disabled = hv.disabled = readingView === 'web' &&
    (!activeSiteState.supported || activeSiteState.blacklisted || !activeSiteState.hostname);
  const note = document.getElementById('view-note')!;
  note.textContent = py.disabled ? t('viewDisabled') : readingView === 'web'
    ? activeSiteState.hostname : t('viewOnly');
  for (const button of document.querySelectorAll<HTMLElement>('.reading-tabs button')) {
    button.setAttribute('aria-pressed', String(button.dataset.view === readingView));
  }
  const video = { enabled: true, hideNative: true, opacity: 50, bottom: 5, fontSize: 20, lines: 1, ...yt };
  for (const field of document.querySelectorAll<HTMLInputElement | HTMLSelectElement>('[data-yt]')) {
    const value = video[field.dataset.yt as keyof typeof video];
    if (field instanceof HTMLInputElement && field.type === 'checkbox') field.checked = Boolean(value);
    else field.value = String(value);
  }
  previewAppearance();
}

function setupReadingViews(): void {
  const py = document.querySelector<HTMLInputElement>('#view-py')!;
  const hv = document.querySelector<HTMLInputElement>('#view-hv')!;
  for (const button of document.querySelectorAll<HTMLButtonElement>('.reading-tabs button')) {
    button.onclick = () => {
      readingView = button.dataset.view!;
      renderView(settings);
    };
  }
  py.onchange = hv.onchange = async () => {
    const pinyin = py.checked, hanViet = hv.checked;
    const prefs = settings.readingAppearance;
    switch (readingView) {
      case 'web': {
        const mode = pinyin ? (hanViet ? 'both' : 'pinyin') : hanViet ? 'han_viet' : 'off';
        document.querySelector<HTMLButtonElement>(`.site-mode-btn[data-reading-mode="${mode}"]`)?.click();
        return;
      }
      case 'card': await saveSettings({ cardPinyin: pinyin, cardHanViet: hanViet }); break;
      case 'panel': await saveSettings({ readingAppearance: { ...prefs, translatePinyin: pinyin, translateHanViet: hanViet } }); break;
      case 'meet': await saveSettings({ showPinyin: pinyin, readingAppearance: { ...prefs, captionHanViet: hanViet } }); break;
      case 'youtube': await saveSettings({ youtube: { ...settings.youtube, pinyin, hanViet } }); break;
    }
  };
  document.getElementById('quick-settings')!.addEventListener('change', event => {
    const field = event.target;
    if (!(field instanceof HTMLInputElement || field instanceof HTMLSelectElement) || !field.dataset.yt) return;
    if (!field.value || !field.checkValidity()) return renderView(settings);
    const value = field instanceof HTMLInputElement && field.type === 'checkbox' ? field.checked : Number(field.value);
    void saveSettings({ youtube: { ...settings.youtube, [field.dataset.yt]: value } });
  });
}
