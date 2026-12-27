import type { RuntimeMessage } from '../shared/types';

export function openSidePanelForTab(senderTabId?: number): Promise<void> {
  return senderTabId
    ? chrome.sidePanel.open({ tabId: senderTabId }).catch(() => {})
    : chrome.tabs
        .query({ active: true, currentWindow: true })
        .then(([activeTab]) =>
          activeTab?.id
            ? chrome.sidePanel.open({ tabId: activeTab.id }).catch(() => {})
            : undefined
        )
        .catch(() => {});
}

export async function openSidePanelWithPending<T>(options: {
  senderTabId?: number;
  payload: T;
  persistPending: (payload: T) => Promise<void>;
  message: RuntimeMessage;
}): Promise<void> {
  // Call sidePanel.open immediately while user gesture is active when invoked from a tab.
  const openPanelPromise = openSidePanelForTab(options.senderTabId);
  await options.persistPending(options.payload);
  await openPanelPromise;
  await chrome.runtime.sendMessage(options.message).catch(() => {});
}
