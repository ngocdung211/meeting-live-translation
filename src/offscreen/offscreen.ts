import {
  detectChineseSourceCandidates,
  getChromeTranslatorApi,
  probeLocalTranslatorAvailability,
  translateWithLocalTranslator
} from '../shared/page-translation';
import type { RuntimeMessage } from '../shared/types';

const activeRequests = new Map<string, AbortController>();

export function handleOffscreenMessage(
  message: RuntimeMessage,
  _sender: chrome.runtime.MessageSender,
  sendResponse: (response: unknown) => void
): boolean {
  if (message.type === 'OFFSCREEN_CANCEL_PAGE_TRANSLATION') {
    const controller = activeRequests.get(message.requestId);
    if (controller) {
      controller.abort();
      activeRequests.delete(message.requestId);
    }
    sendResponse({ ok: true });
    return false;
  }

  if (message.type === 'OFFSCREEN_CHECK_TRANSLATOR') {
    const candidates = detectChineseSourceCandidates('', message.sourceLanguage);
    probeLocalTranslatorAvailability(
      getChromeTranslatorApi(),
      candidates,
      message.targetLanguage || 'vi'
    )
      .then((probe) => sendResponse({ ok: true, ...probe }))
      .catch(() =>
        sendResponse({
          ok: true,
          availability: 'unsupported',
          sourceLanguage: candidates[0] || 'zh-Hant',
          targetLanguage: message.targetLanguage || 'vi'
        })
      );
    return true;
  }

  if (message.type === 'OFFSCREEN_TRANSLATE_PAGE') {
    const controller = new AbortController();
    activeRequests.set(message.requestId, controller);
    const candidates = detectChineseSourceCandidates(message.text, message.sourceLanguage);
    translateWithLocalTranslator(getChromeTranslatorApi(), {
      requestId: message.requestId,
      text: message.text,
      sourceCandidates: candidates,
      targetLanguage: message.targetLanguage || 'vi',
      allowDownload: false,
      signal: controller.signal
    })
      .then((result) => sendResponse(result))
      .catch(() =>
        sendResponse({
          ok: false,
          requestId: message.requestId,
          code: 'LOCAL_UNAVAILABLE',
          error: 'On-device Local Translator failed in offscreen context.',
          canOfferRemoteFallback: true
        })
      )
      .finally(() => {
        if (activeRequests.get(message.requestId) === controller) {
          activeRequests.delete(message.requestId);
        }
      });
    return true;
  }

  return false;
}

if (typeof chrome !== 'undefined' && chrome.runtime?.onMessage) {
  chrome.runtime.onMessage.addListener(handleOffscreenMessage);
}
