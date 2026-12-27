// Minimal GM.* / GM_* storage declarations for Userscripts (iOS Safari) / Tampermonkey / Violentmonkey
declare function GM_getValue<T>(key: string, defaultValue: T): T;
declare function GM_setValue<T>(key: string, value: T): void;
declare const GM:
  | {
      getValue?: <T>(key: string, defaultValue?: T) => Promise<T>;
      setValue?: (key: string, value: unknown) => Promise<void>;
    }
  | undefined;

export type Provider = 'google' | 'gemini';

export interface UserScriptConfig {
  pinyinEnabled: boolean;
  tapTranslateEnabled: boolean;
  provider: Provider;
  geminiApiKey: string;
  geminiModel: string;
  targetLang: string;
}

export const DEFAULT_CONFIG: UserScriptConfig = {
  pinyinEnabled: true,
  tapTranslateEnabled: false,
  provider: 'google',
  geminiApiKey: '',
  geminiModel: 'gemini-2.5-flash',
  targetLang: 'vi'
};

export const STORAGE_KEY = 'mbt_threads_pinyin_config_v1';

function parseConfigJson(raw: unknown): UserScriptConfig | null {
  if (!raw || typeof raw !== 'string') return null;
  const parsed = JSON.parse(raw) as Partial<UserScriptConfig>;
  return { ...DEFAULT_CONFIG, ...parsed };
}

/**
 * Loads userscript config with strict async GM.getValue priority (iOS Safari Userscripts),
 * falling back to synchronous GM_getValue and localStorage.
 */
export async function loadConfig(): Promise<UserScriptConfig> {
  const readers: Array<() => Promise<unknown> | unknown> = [
    () => (typeof GM !== 'undefined' && typeof GM?.getValue === 'function' ? GM.getValue<string>(STORAGE_KEY, '') : null),
    () => (typeof GM_getValue === 'function' ? GM_getValue<string>(STORAGE_KEY, '') : null),
    () => localStorage.getItem(STORAGE_KEY)
  ];

  for (const read of readers) {
    try {
      const parsed = parseConfigJson(await read());
      if (parsed) return parsed;
    } catch {
      // Fall through to next storage backend (e.g. Safari Private Browsing or missing grant)
    }
  }

  return { ...DEFAULT_CONFIG };
}

export async function saveConfig(cfg: UserScriptConfig): Promise<void> {
  const serialized = JSON.stringify(cfg);
  try {
    if (typeof GM !== 'undefined' && typeof GM?.setValue === 'function') {
      await GM.setValue(STORAGE_KEY, serialized);
    }
  } catch {
    // Ignore storage backend errors
  }
  try {
    if (typeof GM_setValue === 'function') {
      GM_setValue(STORAGE_KEY, serialized);
    }
  } catch {
    // Ignore storage backend errors
  }
  try {
    localStorage.setItem(STORAGE_KEY, serialized);
  } catch {
    // Ignore (e.g. Safari Private Browsing)
  }
}
