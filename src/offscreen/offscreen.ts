import { createLocalTranslatorHost } from '../shared/local-translator-host';
import type { RuntimeMessage } from '../shared/types';

const localHost = createLocalTranslatorHost();

export function handleOffscreenMessage(
  message: RuntimeMessage,
  _sender: chrome.runtime.MessageSender,
  sendResponse: (response: unknown) => void
): boolean {
  if (message.type === 'OFFSCREEN_CANCEL_PAGE_TRANSLATION') {
    localHost.cancel(message.requestId);
    sendResponse({ ok: true });
    return false;
  }

  if (message.type === 'OFFSCREEN_CHECK_TRANSLATOR') {
    localHost
      .probe(message.sourceLanguage, message.targetLanguage)
      .then((probe) => sendResponse({ ok: true, ...probe }));
    return true;
  }

  if (message.type === 'OFFSCREEN_TRANSLATE_PAGE') {
    localHost
      .translate({
        requestId: message.requestId,
        text: message.text,
        sourceLanguage: message.sourceLanguage,
        targetLanguage: message.targetLanguage,
        locale: message.locale,
        allowDownload: false
      })
      .then((result) => sendResponse(result));
    return true;
  }

  return false;
}

if (typeof chrome !== 'undefined' && chrome.runtime?.onMessage) {
  chrome.runtime.onMessage.addListener(handleOffscreenMessage);
}
