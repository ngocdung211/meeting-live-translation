import { usesTraditionalChinese } from './i18n';
import { deleteHistory, historyEnabled, readHistory } from '../shared/translation-history';

export interface HistoryViewController {
  applyLocale(en: boolean): void;
}

export function setupHistory(
  initialEn: boolean,
  copy: (text: string) => Promise<boolean>,
  retry: (source: string, localOnly: boolean) => void
): HistoryViewController {
  const panel = document.querySelector<HTMLDetailsElement>('#translation-history');
  if (!panel) return { applyLocale() {} };
  const enabled = panel.querySelector<HTMLInputElement>('#history-enabled')!;
  const search = panel.querySelector<HTMLInputElement>('#history-search')!;
  const clear = panel.querySelector<HTMLButtonElement>('#history-clear')!;
  const list = panel.querySelector<HTMLElement>('#history-list')!;
  const status = panel.querySelector<HTMLElement>('[role=status]')!;
  const summary = panel.querySelector('summary')!;

  let enabledLabel = panel.querySelector<HTMLElement>('#history-enabled-label');
  if (!enabledLabel) {
    enabledLabel = document.createElement('span');
    enabledLabel.id = 'history-enabled-label';
    enabled.after(enabledLabel);
  }

  let en = initialEn;
  let zh = en && usesTraditionalChinese('en');
  let revision = 0;

  function applyStaticLabels() {
    zh = en && usesTraditionalChinese('en');
    summary.textContent = zh ? '翻譯記錄' : en ? 'Translation history' : 'Lịch sử dịch';
    enabledLabel!.textContent = zh ? ' 在此裝置保留最近 500 筆翻譯' : en
      ? ' Save translations on this device (last 500)'
      : ' Lưu 500 bản dịch gần nhất trên thiết bị';
    search.placeholder = zh ? '搜尋翻譯記錄' : en ? 'Search history' : 'Tìm trong lịch sử';
    search.setAttribute('aria-label', search.placeholder);
    clear.textContent = zh ? '全部清除' : en ? 'Clear all' : 'Xóa tất cả';
  }

  function failed() {
    status.textContent = zh ? '無法讀取翻譯記錄。' : en ? 'Cannot access history.' : 'Không thể truy cập lịch sử.';
  }

  async function render() {
    const current = ++revision;
    if (!panel?.open) return;
    const entries = await readHistory();
    if (current !== revision) return;
    const query = search.value.trim().toLowerCase();
    clear.disabled = !entries.length;
    list.replaceChildren();
    for (const entry of entries) {
      if (![entry.source, entry.result].some(text => text.toLowerCase().includes(query))) continue;
      const item = document.createElement('article');
      const meta = document.createElement('small');
      const pair =
        entry.sourceLanguage && entry.targetLanguage
          ? ` · ${entry.sourceLanguage} → ${entry.targetLanguage}`
          : entry.targetLanguage
          ? ` · → ${entry.targetLanguage}`
          : entry.sourceLanguage
          ? ` · ${entry.sourceLanguage}`
          : '';
      meta.textContent = `${new Date(entry.time).toLocaleString()}${pair}`;
      item.append(meta);
      for (const text of [entry.source, entry.result]) {
        const line = document.createElement('div');
        line.textContent = text;
        item.append(line);
      }
      function action(name: string, label: string, handler: () => void) {
        const button = document.createElement('button');
        button.className = 'btn btn-xs';
        button.setAttribute('data-history-' + name, '');
        button.textContent = label;
        button.onclick = handler;
        item.append(button);
      }
      action('copy', zh ? '複製' : en ? 'Copy' : 'Sao chép', async () => {
        const ok = await copy(entry.result);
        status.textContent = ok ? (zh ? '已複製' : en ? 'Copied' : 'Đã chép') : (zh ? '複製失敗' : en ? 'Copy failed' : 'Không thể chép');
      });
      action('retry', zh ? '重新翻譯' : en ? 'Retranslate' : 'Dịch lại', () => retry(entry.source, !entry.manual || entry.localOnly));
      action('delete', zh ? '刪除' : en ? 'Delete' : 'Xóa', () => deleteHistory(entry.id).then(render).catch(failed));
      list.append(item);
    }
  }

  applyStaticLabels();

  enabled.onchange = async () => {
    enabled.disabled = true;
    try {
      await chrome.storage.local.set({ translationHistoryEnabled: enabled.checked });
    } catch {
      enabled.checked = !enabled.checked;
      failed();
    }
    enabled.disabled = false;
  };
  clear.onclick = () => deleteHistory().then(render).catch(failed);
  search.oninput = () => render().catch(failed);
  panel.ontoggle = () => {
    if (!panel.open) {
      revision++;
      list.replaceChildren();
      return;
    }
    historyEnabled().then(value => {
      enabled.checked = value;
      enabled.disabled = false;
    }).catch(failed);
    render().catch(failed);
  };
  chrome.storage.onChanged.addListener(changes => {
    if (changes.translationHistoryUpdated) render().catch(failed);
    if (changes.translationHistoryEnabled) enabled.checked = changes.translationHistoryEnabled.newValue === true;
  });

  return {
    applyLocale(nextEn: boolean) {
      en = nextEn;
      applyStaticLabels();
      if (panel.open) render().catch(failed);
    }
  };
}
