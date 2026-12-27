import { deleteHistory, historyEnabled, readHistory } from '../shared/translation-history';

export function setupHistory(
  en: boolean,
  copy: (text: string) => Promise<boolean>,
  retry: (source: string, localOnly: boolean) => void
): void {
  const panel = document.querySelector<HTMLDetailsElement>('#translation-history');
  if (!panel) return;
  const enabled = panel.querySelector<HTMLInputElement>('#history-enabled')!;
  const search = panel.querySelector<HTMLInputElement>('#history-search')!;
  const clear = panel.querySelector<HTMLButtonElement>('#history-clear')!;
  const list = panel.querySelector<HTMLElement>('#history-list')!;
  const status = panel.querySelector<HTMLElement>('[role=status]')!;
  panel.querySelector('summary')!.textContent = en ? 'Translation history' : 'Lịch sử dịch';
  enabled.after(en ? ' Save translations on this device (last 500)' : ' Lưu 500 bản dịch gần nhất trên thiết bị');
  search.placeholder = en ? 'Search history' : 'Tìm trong lịch sử';
  search.setAttribute('aria-label', search.placeholder);
  clear.textContent = en ? 'Clear all' : 'Xóa tất cả';
  let revision = 0;
  function failed() {
    status.textContent = en ? 'Cannot access history.' : 'Không thể truy cập lịch sử.';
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
      const time = document.createElement('small');
      time.textContent = new Date(entry.time).toLocaleString();
      item.append(time);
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
      action('copy', en ? 'Copy' : 'Sao chép', async () => {
        const ok = await copy(entry.result);
        status.textContent = ok ? (en ? 'Copied' : 'Đã chép') : (en ? 'Copy failed' : 'Không thể chép');
      });
      action('retry', en ? 'Retranslate' : 'Dịch lại', () => retry(entry.source, !entry.manual || entry.localOnly));
      action('delete', en ? 'Delete' : 'Xóa', () => deleteHistory(entry.id).then(render).catch(failed));
      list.append(item);
    }
  }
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
}
