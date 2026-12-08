import { getSettings } from '../shared/storage';

async function requestMicPermission(): Promise<void> {
  const settings = await getSettings().catch(() => null);
  const isEn = settings?.uiLocale === 'en';

  const titleEl = document.getElementById('title');
  const descEl = document.getElementById('desc');
  const statusEl = document.getElementById('status');
  const retryBtn = document.getElementById('btn-retry') as HTMLButtonElement | null;

  if (isEn) {
    if (titleEl) titleEl.textContent = 'Allow Microphone Access';
    if (descEl) {
      descEl.textContent =
        'Chrome needs a one-time Allow confirmation so the Side Panel can transcribe speech from your computer microphone.';
    }
    if (retryBtn) retryBtn.textContent = 'Request permission again';
  }

  if (statusEl) {
    statusEl.className = 'status';
    statusEl.textContent = isEn ? 'Requesting microphone access...' : 'Đang yêu cầu quyền Microphone...';
  }

  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    stream.getTracks().forEach((track) => track.stop());
    if (statusEl) {
      statusEl.className = 'status ok';
      statusEl.textContent = isEn
        ? 'Microphone granted! Closing this tab so you can click Mic in the Side Panel...'
        : 'Đã cấp quyền Microphone! Tab này sẽ tự đóng, hãy bấm Nghe Mic trong Side Panel...';
    }
    setTimeout(() => window.close(), 1200);
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    if (statusEl) {
      statusEl.className = 'status err';
      statusEl.textContent = isEn
        ? `Permission denied (${msg}). Please allow microphone in Chrome site settings and retry.`
        : `Chưa được cấp quyền (${msg}). Hãy cho phép Microphone trên thanh địa chỉ Chrome rồi bấm thử lại.`;
    }
  }
}

document.getElementById('btn-retry')?.addEventListener('click', () => {
  requestMicPermission().catch(() => {});
});

requestMicPermission().catch(() => {});
