import { normalizeForMatch } from '../shared/segmenter';
import { CaptionReadings } from '../shared/learning-readings';
import {
  AnalyzedToken,
  analyzeChineseSentence,
  evaluateTokenVisualStyle
} from '../shared/chinese-nlp';
import { CaptionLookup, markLookupToken } from '../shared/caption-lookup';
import { CaptionSentenceTranslator } from '../shared/caption-sentence-translator';
import { glossItemKey, InlineGlossClient } from '../shared/inline-gloss';
import { type CaptionSettings, saveSettings } from '../shared/content-settings';
import {
  DEFAULT_OVERLAY_HEIGHT,
  DEFAULT_OVERLAY_WIDTH,
  TranscriptSegment
} from '../shared/types';

export interface OverlayCallbacks {
  onToggleMeetCC?: () => void;
  platformName?: string;
  playerStyle?: string;
}

declare global {
  interface Window {
    documentPictureInPicture?: {
      window: Window | null;
      requestWindow(options?: { width?: number; height?: number }): Promise<Window>;
    };
  }
}

function hexToRgba(hex: string, alpha: number): string {
  const clean = hex.replace('#', '').trim();
  if (clean.length !== 6) {
    return `rgba(15, 23, 42, ${alpha})`;
  }
  const r = parseInt(clean.slice(0, 2), 16);
  const g = parseInt(clean.slice(2, 4), 16);
  const b = parseInt(clean.slice(4, 6), 16);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
}

const EMPTY_SET = new Set<string>();
const CLAUSE_PUNCT_RE = /^[，,、；;。？！?!：:]$/;
const CLAUSE_TEXT_SPLIT_RE = /([。？！；，、]|[.!?;:]+(?=\s+\S)|,(?!\d)(?=\s+\S))/g;
const NON_CONTAINER_FULLSCREEN_TAGS = new Set([
  'VIDEO',
  'IFRAME',
  'IMG',
  'CANVAS',
  'SVG',
  'AUDIO'
]);

type PopoverCapableElement = HTMLDivElement & {
  showPopover?: () => void;
  hidePopover?: () => void;
};

type DocumentWithFullscreen = Document & {
  webkitFullscreenElement?: Element | null;
};

function getFullscreenElement(doc: Document = document): Element | null {
  let current: Element | null =
    doc.fullscreenElement ?? (doc as DocumentWithFullscreen).webkitFullscreenElement ?? null;
  while (current?.shadowRoot?.fullscreenElement) {
    current = current.shadowRoot.fullscreenElement;
  }
  return current;
}

function canMountOverlayInside(el: Element): el is HTMLElement {
  return (
    el instanceof HTMLElement &&
    !NON_CONTAINER_FULLSCREEN_TAGS.has(el.tagName) &&
    !el.shadowRoot
  );
}

export function clampBoxPosition(
  left: number,
  top: number,
  boxWidth: number,
  boxHeight: number,
  viewportWidth: number,
  viewportHeight: number,
  margin = 8
): { left: number; top: number } {
  const maxLeft = Math.max(margin, viewportWidth - boxWidth - margin);
  const maxTop = Math.max(margin, viewportHeight - boxHeight - margin);
  return {
    left: Math.round(Math.max(margin, Math.min(maxLeft, left))),
    top: Math.round(Math.max(margin, Math.min(maxTop, top)))
  };
}

export function appendTextWithClauseGaps(container: HTMLElement, text: string): void {
  container.innerHTML = '';
  const parts = text.split(CLAUSE_TEXT_SPLIT_RE);
  for (let i = 0; i < parts.length; i++) {
    const part = parts[i];
    if (!part) continue;
    if (i % 2 === 1 && i < parts.length - 1 && parts.slice(i + 1).join('').trim().length > 0) {
      const span = document.createElement('span');
      span.className = 'mbt-clause-sep';
      span.textContent = part;
      container.appendChild(span);
    } else {
      container.appendChild(document.createTextNode(part));
    }
  }
}

function captureTopAnchor(container: HTMLElement): { el: HTMLElement; offset: number } | null {
  const containerTop = container.getBoundingClientRect().top;
  const items = container.querySelectorAll<HTMLElement>('.mbt-item');
  for (let i = 0; i < items.length; i++) {
    const item = items[i];
    const rect = item.getBoundingClientRect();
    if (rect.bottom > containerTop + 4) {
      return { el: item, offset: rect.top - containerTop };
    }
  }
  return null;
}

const SHARED_SUBTITLE_CSS = `
  .mbt-scroll {
    flex: 1;
    min-height: 0;
    height: 100%;
    overflow-y: auto;
    padding: 4px 18px 16px;
    display: flex;
    flex-direction: column;
    gap: 12px;
    overflow-anchor: none;
  }
  .mbt-pip-root {
    position: relative;
    width: 100vw;
    height: 100vh;
    display: flex;
    flex-direction: column;
    overflow: hidden;
  }
  .mbt-pip-root .mbt-scroll {
    height: 100%;
    padding: 14px 18px 18px;
  }
  .mbt-scroll::-webkit-scrollbar {
    width: 5px;
  }
  .mbt-scroll::-webkit-scrollbar-track {
    background: transparent;
  }
  .mbt-scroll::-webkit-scrollbar-thumb {
    background: rgba(148, 163, 184, 0.35);
    border-radius: 999px;
  }
  .mbt-empty {
    font-size: 13.5px;
    color: #94a3b8;
    text-align: center;
    padding: 8px 0;
  }
  .mbt-empty-btn {
    appearance: none;
    border: 1px solid rgba(148, 163, 184, 0.35);
    background: rgba(30, 41, 59, 0.72);
    color: #e2e8f0;
    font-family: inherit;
    font-size: 13px;
    padding: 6px 14px;
    border-radius: 8px;
    cursor: pointer;
    transition: background 0.15s ease, border-color 0.15s ease, color 0.15s ease;
  }
  .mbt-empty-btn:hover {
    background: rgba(51, 65, 85, 0.9);
    border-color: rgba(148, 163, 184, 0.65);
    color: #ffffff;
  }
  .mbt-empty-btn:focus-visible {
    outline: 2px solid #60a5fa;
    outline-offset: 2px;
  }
  .mbt-empty.hidden {
    display: none;
  }
  .mbt-item {
    display: flex;
    flex-direction: column;
    gap: 5px;
    padding-bottom: 10px;
    border-bottom: 1px solid rgba(148, 163, 184, 0.14);
  }
  .mbt-item:last-child {
    padding-bottom: 0;
    border-bottom: none;
  }
  .mbt-speaker {
    font-size: 11px;
    color: #94a3b8;
  }
  .mbt-src-wrap {
    display: block;
  }
  .mbt-plain-src {
    font-size: var(--mbt-zh-size, 18px);
    line-height: 1.42;
    font-weight: 400;
    color: var(--mbt-zh-color, #ffffff);
    word-break: break-word;
  }
  .mbt-zh-line {
    display: flex;
    flex-wrap: wrap;
    align-items: flex-end;
    row-gap: 6px;
    column-gap: var(--mbt-word-gap, 11px);
    line-height: 1.25;
  }
  .mbt-zh-line.pinyin-below {
    align-items: flex-start;
  }
  .mbt-punct {
    font-size: var(--mbt-zh-size, 18px);
    color: var(--mbt-zh-color, #ffffff);
    line-height: 1.22;
    opacity: 0.82;
    margin-left: calc(var(--mbt-word-gap, 11px) * -0.55);
    margin-right: var(--mbt-clause-gap, 18px);
  }
  .mbt-punct.is-last {
    margin-right: 0;
  }
  .mbt-clause-sep {
    display: inline-block;
    margin-right: var(--mbt-clause-gap, 18px);
  }
  .mbt-word {
    display: inline-flex;
    flex-direction: column;
    align-items: center;
    justify-content: flex-end;
    padding: 0 1px;
    color: var(--mbt-zh-color, #ffffff);
  }
  .mbt-zh-line.has-gloss:not(.pinyin-below) .mbt-word:not(.has-word-gloss)::after {
    content: '\\00a0';
    order: 3;
    font-size: var(--mbt-gloss-size, 11px);
    line-height: 1.2;
    height: 1.2em;
    margin-top: 2px;
    visibility: hidden;
  }
  .mbt-zh-line.has-gloss:not(.pinyin-below) .mbt-punct {
    padding-bottom: calc(var(--mbt-gloss-size, 11px) * 1.2 + 2px);
  }
  .mbt-word.tier-high {
    color: var(--mbt-high-color, #fbbf24);
  }
  .mbt-py {
    order: 1;
    font-size: var(--mbt-pinyin-size, 12px);
    line-height: 1.15;
    font-weight: 400;
    color: var(--mbt-pinyin-color, inherit);
    white-space: nowrap;
    text-align: center;
    padding: 0 1px;
    margin-bottom: 2px;
    opacity: 0.94;
  }
  .mbt-zh-line.pinyin-below .mbt-py {
    order: 2;
    margin-bottom: 0;
    margin-top: 2px;
  }
  .mbt-hz {
    order: 2;
    font-size: var(--mbt-zh-size, 18px);
    line-height: 1.22;
    font-weight: 400;
    color: inherit;
    white-space: nowrap;
    text-align: center;
  }
  .mbt-zh-line.pinyin-below .mbt-hz {
    order: 1;
  }
  .mbt-gloss {
    order: 3;
    font-size: var(--mbt-gloss-size, 11px);
    line-height: 1.2;
    height: 1.2em;
    color: var(--mbt-vi-color, #cbd5e1);
    opacity: 0.9;
    white-space: nowrap;
    max-width: 11ch;
    overflow: hidden;
    text-overflow: ellipsis;
    text-align: center;
    margin-top: 2px;
  }
  .mbt-vi {
    font-size: var(--mbt-vi-size, 15px);
    line-height: 1.45;
    min-height: 1.45em;
    font-weight: 400;
    color: var(--mbt-vi-color, #cbd5e1);
    word-break: break-word;
  }
  .mbt-vi.hidden {
    display: none;
  }
  .mbt-vi.pending {
    opacity: 0.45;
  }
  .mbt-vi.translation-error {
    font-style: italic;
  }
  .mbt-jump-bottom {
    position: absolute;
    bottom: 10px;
    right: 14px;
    z-index: 7;
    appearance: none;
    border: 1px solid rgba(96, 165, 250, 0.45);
    background: rgba(37, 99, 235, 0.94);
    color: #ffffff;
    font-family: inherit;
    font-size: 11.5px;
    font-weight: 500;
    line-height: 1;
    padding: 6px 11px;
    border-radius: 999px;
    cursor: pointer;
    box-shadow: 0 4px 14px rgba(0, 0, 0, 0.36);
    transition: background 0.15s ease, transform 0.12s ease;
  }
  .mbt-jump-bottom:hover {
    background: #1d4ed8;
    transform: translateY(-1px);
  }
  .mbt-jump-bottom:focus-visible {
    outline: 2px solid #93c5fd;
    outline-offset: 2px;
  }
  .mbt-jump-bottom.hidden {
    display: none !important;
  }
`;

export class FloatingSubtitleOverlay {
  private static activeInstance: FloatingSubtitleOverlay | null = null;

  private hostEl: PopoverCapableElement;
  private shadow: ShadowRoot;
  private disposed = false;
  private popoverActive = false;
  private boxEl!: HTMLDivElement;
  private dragZoneEl!: HTMLDivElement;
  private resetPosBtnEl!: HTMLButtonElement;
  private pipBtnEl!: HTMLButtonElement;
  private noticeEl!: HTMLDivElement;
  private noticeTimer: ReturnType<typeof setTimeout> | null = null;
  private scrollEl!: HTMLDivElement;
  private jumpBtnEl!: HTMLButtonElement;
  private emptyEl!: HTMLDivElement;
  private emptyTextEl!: HTMLSpanElement;
  private emptyActionBtnEl!: HTMLButtonElement;

  // Picture-in-Picture window state
  private pipWindow: Window | null = null;
  private pipRootEl: HTMLDivElement | null = null;
  private pendingPipScroll: HTMLDivElement | null = null;
  private pipScrollEl: HTMLDivElement | null = null;
  private pipJumpBtnEl: HTMLButtonElement | null = null;
  private pipAutoScroll = true;
  private readonly captionLookup: CaptionLookup;
  private pipCaptionLookup: CaptionLookup | null = null;
  private readonly captionSentenceTranslator: CaptionSentenceTranslator;
  private pipCaptionSentenceTranslator: CaptionSentenceTranslator | null = null;
  private readonly inlineGloss = new InlineGlossClient();

  private settings: CaptionSettings;
  private readonly readings = new CaptionReadings();
  private callbacks: OverlayCallbacks;
  private segments: TranscriptSegment[] = [];
  private autoScroll = true;
  private inActiveRoom = true;
  private captionDetected = false;
  private visualSettingsKey = '';
  private tokenCache = new Map<string, AnalyzedToken[]>();

  // Dragging state
  private isDragging = false;
  private dragOffsetX = 0;
  private dragOffsetY = 0;
  private customPos: { left: number; top: number } | null = null;

  private readonly handleWindowResize = (): void => {
    if (!this.disposed) {
      this.clampCurrentPositionToViewport();
    }
  };

  private readonly handleFullscreenChange = (): void => {
    if (this.disposed) return;
    this.syncHostMount(true);
    this.captionLookup.close();
    this.clampCurrentPositionToViewport();
    // Chrome may finalize fullscreen viewport dimensions on the next animation frame.
    requestAnimationFrame(() => {
      if (!this.disposed) {
        this.clampCurrentPositionToViewport();
      }
    });
  };

  constructor(initialSettings: CaptionSettings, callbacks: OverlayCallbacks = {}) {
    this.settings = initialSettings;
    this.callbacks = callbacks;

    if (
      typeof initialSettings.overlayLeft === 'number' &&
      typeof initialSettings.overlayTop === 'number'
    ) {
      this.customPos = {
        left: initialSettings.overlayLeft,
        top: initialSettings.overlayTop
      };
    }

    FloatingSubtitleOverlay.activeInstance?.dispose();
    const existing = document.getElementById('mbt-overlay-host');
    if (existing) existing.remove();
    FloatingSubtitleOverlay.activeInstance = this;

    this.hostEl = document.createElement('div') as PopoverCapableElement;
    this.hostEl.id = 'mbt-overlay-host';
    this.applyHostResetStyles();
    // Isolate click/dblclick inside the shadow host from parent fullscreen players (e.g. YouTube #movie_player).
    this.hostEl.addEventListener('click', (e) => e.stopPropagation());
    this.hostEl.addEventListener('dblclick', (e) => e.stopPropagation());
    this.shadow = this.hostEl.attachShadow({ mode: 'open' });
    this.buildDOM();
    this.captionLookup = new CaptionLookup(
      this.scrollEl,
      this.shadow,
      () => this.settings,
      undefined,
      undefined,
      { getSourceUrl: () => window.location.href }
    );
    this.captionSentenceTranslator = new CaptionSentenceTranslator(
      this.scrollEl,
      this.shadow,
      () => this.settings,
      { getSourceUrl: () => window.location.href }
    );
    this.syncHostMount();
    document.addEventListener('fullscreenchange', this.handleFullscreenChange);
    document.addEventListener('webkitfullscreenchange', this.handleFullscreenChange);
    this.applySettings(initialSettings);
  }

  private applyHostResetStyles(): void {
    // Keep the host out of Meet's flex/grid flow and suppress UA [popover] chrome when used as Top Layer fallback.
    Object.assign(this.hostEl.style, {
      position: 'fixed',
      inset: 'auto',
      top: '0px',
      left: '0px',
      width: '0px',
      height: '0px',
      margin: '0px',
      padding: '0px',
      border: '0px',
      overflow: 'visible',
      background: 'transparent',
      zIndex: '2147483646'
    });
  }

  private deactivatePopover(): void {
    if (!this.popoverActive && !this.hostEl.hasAttribute('popover')) {
      return;
    }
    try {
      this.hostEl.hidePopover?.();
    } catch {
      // Ignore if element is already detached or not in an open popover state.
    }
    this.hostEl.removeAttribute('popover');
    this.popoverActive = false;
  }

  private activatePopover(forceReenter: boolean): void {
    if (typeof this.hostEl.showPopover !== 'function') {
      return;
    }
    this.hostEl.setAttribute('popover', 'manual');
    if (forceReenter && this.popoverActive) {
      try {
        this.hostEl.hidePopover?.();
      } catch {
        // Ignore if already closed.
      }
      this.popoverActive = false;
    }
    try {
      this.hostEl.showPopover();
      this.popoverActive = true;
    } catch {
      this.popoverActive = false;
    }
  }

  private syncHostMount(forceTopLayerReenter = false): void {
    if (this.disposed) return;

    if (this.callbacks.playerStyle) {
      const player = document.getElementById('movie_player');
      if (!player) {
        this.hostEl.remove();
        return;
      }
      if (this.hostEl.parentElement !== player) {
        Object.assign(this.hostEl.style, {
          position: 'absolute', inset: '0', width: '100%', height: '100%', zIndex: '40'
        });
        player.appendChild(this.hostEl);
      }
      return;
    }
    const fs = getFullscreenElement(document);
    const usePopoverFallback = Boolean(fs && !canMountOverlayInside(fs));
    const targetParent: HTMLElement =
      fs && canMountOverlayInside(fs) ? fs : document.documentElement;

    if (!usePopoverFallback) {
      this.deactivatePopover();
    }

    if (this.hostEl.parentNode !== targetParent) {
      // Reparenting resets scrollTop on scrollable descendants; preserve or re-pin it cleanly.
      const prevScrollTop = this.scrollEl.scrollTop;
      if (usePopoverFallback && this.popoverActive) {
        this.deactivatePopover();
      }
      targetParent.appendChild(this.hostEl);
      this.scrollEl.scrollTop = this.autoScroll ? this.scrollEl.scrollHeight : prevScrollTop;
    }

    if (usePopoverFallback) {
      this.activatePopover(forceTopLayerReenter || !this.popoverActive);
    }
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    if (this.noticeTimer) {
      clearTimeout(this.noticeTimer);
      this.noticeTimer = null;
    }
    document.removeEventListener('fullscreenchange', this.handleFullscreenChange);
    document.removeEventListener('webkitfullscreenchange', this.handleFullscreenChange);
    window.removeEventListener('resize', this.handleWindowResize);
    this.deactivatePopover();
    this.captionLookup.dispose();
    this.captionSentenceTranslator.dispose();
    this.pipCaptionSentenceTranslator?.dispose();
    this.pipCaptionSentenceTranslator = null;
    this.hostEl.remove();
    if (FloatingSubtitleOverlay.activeInstance === this) {
      FloatingSubtitleOverlay.activeInstance = null;
    }
  }

  private computeVisualSettingsKey(s: CaptionSettings): string {
    return [
      s.sourceLang,
      s.targetLang,
      s.showPinyin,
      s.zhFontSize,
      JSON.stringify(s.readingAppearance),
      s.showSentenceTranslation,
      s.showInlineGloss,
      s.wordLookupMode,
      s.pinyinPosition,
      s.hidePinyinThreshold,
      s.hideLookupThreshold,
      s.enableLevelColor,
      s.highLevelThreshold,
      s.showSpeakerInOverlay
    ].join('|');
  }

  private buildDOM(): void {
    const style = document.createElement('style');
    style.textContent = `
      :host {
        all: initial;
        position: fixed;
        inset: auto;
        top: 0;
        left: 0;
        width: 0;
        height: 0;
        margin: 0;
        padding: 0;
        border: 0;
        overflow: visible;
        background: transparent;
        z-index: 2147483646;
        font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "PingFang TC", "Noto Sans TC", "Microsoft JhengHei", sans-serif;
      }
      .mbt-box {
        position: fixed;
        bottom: 86px;
        left: 50%;
        transform: translateX(-50%);
        width: var(--mbt-width, min(${DEFAULT_OVERLAY_WIDTH}px, 90vw));
        height: var(--mbt-height, ${DEFAULT_OVERLAY_HEIGHT}px);
        min-width: 280px;
        max-width: 95vw;
        min-height: 76px;
        max-height: min(80vh, calc(100vh - 94px));
        background: var(--mbt-bg-rgba, rgba(15, 23, 42, 0.88));
        backdrop-filter: blur(14px);
        -webkit-backdrop-filter: blur(14px);
        border: 1px solid rgba(148, 163, 184, 0.22);
        border-radius: 12px;
        box-shadow: 0 10px 32px rgba(0, 0, 0, 0.35);
        z-index: 2147483640;
        display: flex;
        flex-direction: column;
        overflow: hidden;
      }
      .mbt-resizer {
        position: absolute;
        z-index: 5;
      }
      .mbt-resizer-n {
        top: 0;
        left: 14px;
        right: 36px;
        height: 5px;
        cursor: ns-resize;
      }
      .mbt-resizer-s {
        bottom: 0;
        left: 14px;
        right: 16px;
        height: 6px;
        cursor: ns-resize;
      }
      .mbt-resizer-e {
        right: 0;
        top: 20px;
        bottom: 16px;
        width: 6px;
        cursor: ew-resize;
      }
      .mbt-resizer-w {
        left: 0;
        top: 20px;
        bottom: 16px;
        width: 6px;
        cursor: ew-resize;
      }
      .mbt-resizer-se {
        right: 0;
        bottom: 0;
        width: 16px;
        height: 16px;
        cursor: nwse-resize;
      }
      .mbt-resizer-se::after {
        content: '';
        position: absolute;
        right: 4px;
        bottom: 4px;
        width: 7px;
        height: 7px;
        border-right: 2px solid rgba(148, 163, 184, 0);
        border-bottom: 2px solid rgba(148, 163, 184, 0);
        transition: border-color 0.15s ease;
      }
      .mbt-box:hover .mbt-resizer-se::after {
        border-color: rgba(148, 163, 184, 0.55);
      }
      .mbt-box.custom-pos {
        bottom: auto;
        transform: none;
        max-height: 80vh;
      }
      .mbt-box.hidden {
        display: none !important;
      }
      .mbt-top-strip {
        height: 24px;
        width: 100%;
        display: flex;
        align-items: center;
        justify-content: center;
        position: relative;
        flex-shrink: 0;
        cursor: grab;
      }
      .mbt-top-strip:active {
        cursor: grabbing;
      }
      .mbt-grip {
        width: 36px;
        height: 3px;
        border-radius: 999px;
        background: rgba(148, 163, 184, 0.22);
        transition: background 0.15s ease;
      }
      .mbt-box:hover .mbt-grip {
        background: rgba(148, 163, 184, 0.55);
      }
      .mbt-strip-actions {
        position: absolute;
        right: 8px;
        top: 50%;
        transform: translateY(-50%);
        display: flex;
        align-items: center;
        gap: 4px;
      }
      .mbt-strip-btn {
        appearance: none;
        border: 1px solid transparent;
        background: transparent;
        color: rgba(203, 213, 225, 0.85);
        font-family: inherit;
        font-size: 11px;
        line-height: 1;
        padding: 3px 6px;
        border-radius: 5px;
        cursor: pointer;
        opacity: 0.72;
        display: inline-flex;
        align-items: center;
        gap: 3px;
        transition: opacity 0.15s ease, background 0.15s ease, color 0.15s ease;
      }
      .mbt-box:hover .mbt-strip-btn,
      .mbt-strip-btn:focus-visible {
        opacity: 1;
      }
      .mbt-strip-btn:hover {
        background: rgba(148, 163, 184, 0.22);
        color: #ffffff;
      }
      .mbt-strip-btn:focus-visible {
        outline: 2px solid #60a5fa;
        outline-offset: 1px;
      }
      .mbt-strip-btn.hidden {
        display: none;
      }
      .mbt-notice {
        font-size: 11.5px;
        color: #fef08a;
        background: rgba(113, 63, 18, 0.75);
        border-bottom: 1px solid rgba(250, 204, 21, 0.3);
        padding: 4px 12px;
        text-align: center;
        flex-shrink: 0;
      }
      .mbt-notice.hidden {
        display: none;
      }
      ${SHARED_SUBTITLE_CSS}
      ${this.callbacks.playerStyle ?? ''}
    `;

    this.boxEl = document.createElement('div');
    this.boxEl.className = 'mbt-box';
    // Prevent double-clicking inside the subtitle box from toggling Google Meet's fullscreen container.
    this.boxEl.addEventListener('dblclick', (e) => e.stopPropagation());

    this.dragZoneEl = document.createElement('div');
    this.dragZoneEl.className = 'mbt-top-strip';
    this.dragZoneEl.title = 'Kéo để di chuyển khung phụ đề';
    const grip = document.createElement('div');
    grip.className = 'mbt-grip';

    const stripActions = document.createElement('div');
    stripActions.className = 'mbt-strip-actions';

    this.resetPosBtnEl = document.createElement('button');
    this.resetPosBtnEl.type = 'button';
    this.resetPosBtnEl.className = `mbt-strip-btn ${this.customPos ? '' : 'hidden'}`;
    this.resetPosBtnEl.textContent = '↺ Đặt lại vị trí';
    this.resetPosBtnEl.title = 'Đưa khung phụ đề về vị trí mặc định';
    this.resetPosBtnEl.addEventListener('click', (e) => {
      e.stopPropagation();
      this.resetPosition();
    });

    this.pipBtnEl = document.createElement('button');
    this.pipBtnEl.type = 'button';
    this.pipBtnEl.className = 'mbt-strip-btn';
    this.pipBtnEl.textContent = '⧉ Tách cửa sổ';
    this.pipBtnEl.title = 'Tách cửa sổ nổi luôn hiện khi chuyển Tab (Alt+W / Ctrl+Shift+W)';
    this.pipBtnEl.addEventListener('click', (e) => {
      e.stopPropagation();
      this.togglePictureInPicture().catch(() => {});
    });

    stripActions.append(this.resetPosBtnEl, this.pipBtnEl);
    this.dragZoneEl.append(grip, stripActions);
    this.setupDrag(this.dragZoneEl);

    this.noticeEl = document.createElement('div');
    this.noticeEl.className = 'mbt-notice hidden';
    this.noticeEl.setAttribute('role', 'status');

    this.scrollEl = document.createElement('div');
    this.scrollEl.className = 'mbt-scroll';
    this.scrollEl.addEventListener('wheel', (e) => e.stopPropagation(), { passive: true });
    this.scrollEl.addEventListener('scroll', () => {
      const dist =
        this.scrollEl.scrollHeight - this.scrollEl.scrollTop - this.scrollEl.clientHeight;
      this.autoScroll = dist < 28;
      this.syncJumpButtonVisibility();
    });

    this.jumpBtnEl = document.createElement('button');
    this.jumpBtnEl.type = 'button';
    this.jumpBtnEl.className = 'mbt-jump-bottom hidden';
    this.jumpBtnEl.textContent = '↓ Mới nhất';
    this.jumpBtnEl.addEventListener('click', (e) => {
      e.stopPropagation();
      this.scrollToLatest(false);
    });

    this.emptyEl = document.createElement('div');
    this.emptyEl.className = 'mbt-empty';

    this.emptyTextEl = document.createElement('span');
    this.emptyTextEl.textContent = 'Đang chờ phụ đề...';

    this.emptyActionBtnEl = document.createElement('button');
    this.emptyActionBtnEl.type = 'button';
    this.emptyActionBtnEl.className = 'mbt-empty-btn hidden';
    this.emptyActionBtnEl.textContent = 'Chưa bật phụ đề trên Meet — Nhấn vào đây hoặc phím C để bật';
    this.emptyActionBtnEl.addEventListener('click', () => {
      this.callbacks.onToggleMeetCC?.();
    });

    this.emptyEl.append(this.emptyTextEl, this.emptyActionBtnEl);

    this.scrollEl.appendChild(this.emptyEl);
    this.boxEl.append(this.dragZoneEl, this.noticeEl, this.scrollEl, this.jumpBtnEl);
    this.setupResizers();
    window.addEventListener('resize', this.handleWindowResize);
    this.shadow.append(style, this.boxEl);
  }

  private syncJumpButtonVisibility(): void {
    const hasItems = this.segments.length > 0;
    const isEn = this.settings.uiLocale === 'en';
    const label = isEn ? '↓ Latest' : '↓ Mới nhất';

    this.jumpBtnEl.textContent = label;
    this.jumpBtnEl.classList.toggle('hidden', !hasItems || this.autoScroll);

    if (this.pipJumpBtnEl) {
      this.pipJumpBtnEl.textContent = label;
      this.pipJumpBtnEl.classList.toggle('hidden', !hasItems || this.pipAutoScroll);
    }
  }

  public scrollToLatest(inPip = false): void {
    if (inPip && this.pipScrollEl) {
      this.pipAutoScroll = true;
      this.pipScrollEl.scrollTo?.({ top: this.pipScrollEl.scrollHeight, behavior: 'smooth' });
      this.pipScrollEl.scrollTop = this.pipScrollEl.scrollHeight;
    } else {
      this.autoScroll = true;
      this.scrollEl.scrollTo?.({ top: this.scrollEl.scrollHeight, behavior: 'smooth' });
      this.scrollEl.scrollTop = this.scrollEl.scrollHeight;
    }
    this.syncJumpButtonVisibility();
  }

  private setupResizers(): void {
    const dirs = ['n', 's', 'e', 'w', 'se'] as const;
    type Dir = (typeof dirs)[number];

    let activeDir: Dir | null = null;
    let startX = 0;
    let startY = 0;
    let startW = 0;
    let startH = 0;
    let startLeft = 0;
    let startTop = 0;

    for (const dir of dirs) {
      const handle = document.createElement('div');
      handle.className = `mbt-resizer mbt-resizer-${dir}`;
      handle.addEventListener('mousedown', (e: MouseEvent) => {
        e.preventDefault();
        e.stopPropagation();
        const rect = this.boxEl.getBoundingClientRect();
        activeDir = dir;
        startX = e.clientX;
        startY = e.clientY;
        startW = rect.width;
        startH = rect.height;
        startLeft = rect.left;
        startTop = rect.top;
      });
      this.boxEl.appendChild(handle);
    }

    window.addEventListener('mousemove', (e: MouseEvent) => {
      if (!activeDir) return;
      const dx = e.clientX - startX;
      const dy = e.clientY - startY;

      let nextW = startW;
      let nextH = startH;
      let nextLeft = startLeft;
      let nextTop = startTop;
      let movedOrigin = false;

      if (activeDir === 'e' || activeDir === 'se') {
        nextW = Math.max(280, Math.min(window.innerWidth - 16, startW + dx));
      } else if (activeDir === 'w') {
        const clampedW = Math.max(280, Math.min(window.innerWidth - 16, startW - dx));
        nextLeft = startLeft + (startW - clampedW);
        nextW = clampedW;
        movedOrigin = true;
      }

      if (activeDir === 's' || activeDir === 'se') {
        nextH = Math.max(76, Math.min(window.innerHeight * 0.8, startH + dy));
        if (this.customPos) {
          movedOrigin = true;
        }
      } else if (activeDir === 'n') {
        const clampedH = Math.max(76, Math.min(window.innerHeight * 0.8, startH - dy));
        if (this.customPos) {
          nextTop = startTop + (startH - clampedH);
          movedOrigin = true;
        }
        nextH = clampedH;
      }

      this.boxEl.style.setProperty('--mbt-width', `${Math.round(nextW)}px`);
      this.boxEl.style.setProperty('--mbt-height', `${Math.round(nextH)}px`);

      if (movedOrigin) {
        const clamped = clampBoxPosition(
          nextLeft,
          nextTop,
          nextW,
          nextH,
          window.innerWidth,
          window.innerHeight
        );
        this.customPos = clamped;
        this.boxEl.classList.add('custom-pos');
        this.boxEl.style.left = `${clamped.left}px`;
        this.boxEl.style.top = `${clamped.top}px`;
        this.resetPosBtnEl.classList.remove('hidden');
      }
    });

    window.addEventListener('mouseup', () => {
      if (!activeDir) return;
      activeDir = null;
      this.clampCurrentPositionToViewport();
      const rect = this.boxEl.getBoundingClientRect();
      saveSettings({
        overlayHeight: Math.round(rect.height),
        overlayWidth: Math.round(rect.width),
        ...(this.customPos
          ? { overlayLeft: this.customPos.left, overlayTop: this.customPos.top }
          : {})
      }).catch(() => {});
    });
  }

  private setupDrag(handle: HTMLElement): void {
    handle.addEventListener('mousedown', (e: MouseEvent) => {
      if ((e.target as HTMLElement).closest('button')) return;
      this.isDragging = true;
      const rect = this.boxEl.getBoundingClientRect();
      this.dragOffsetX = e.clientX - rect.left;
      this.dragOffsetY = e.clientY - rect.top;
      e.preventDefault();
    });

    window.addEventListener('mousemove', (e: MouseEvent) => {
      if (!this.isDragging) return;
      const rect = this.boxEl.getBoundingClientRect();
      const clamped = clampBoxPosition(
        e.clientX - this.dragOffsetX,
        e.clientY - this.dragOffsetY,
        rect.width,
        rect.height,
        window.innerWidth,
        window.innerHeight
      );
      this.customPos = clamped;
      this.boxEl.classList.add('custom-pos');
      this.boxEl.style.left = `${clamped.left}px`;
      this.boxEl.style.top = `${clamped.top}px`;
      this.resetPosBtnEl.classList.remove('hidden');
    });

    window.addEventListener('mouseup', () => {
      if (!this.isDragging) return;
      this.isDragging = false;
      if (this.customPos) {
        saveSettings({
          overlayLeft: this.customPos.left,
          overlayTop: this.customPos.top
        }).catch(() => {});
      }
    });
  }

  public clampCurrentPositionToViewport(): void {
    if (!this.customPos) return;
    const rect = this.boxEl.getBoundingClientRect();
    const w = rect.width || this.settings.overlayWidth || Math.min(DEFAULT_OVERLAY_WIDTH, window.innerWidth * 0.9);
    const h = rect.height || Math.min(this.settings.overlayHeight || DEFAULT_OVERLAY_HEIGHT, window.innerHeight * 0.8);
    const clamped = clampBoxPosition(
      this.customPos.left,
      this.customPos.top,
      w,
      h,
      window.innerWidth,
      window.innerHeight
    );
    this.customPos = clamped;
    this.boxEl.style.left = `${clamped.left}px`;
    this.boxEl.style.top = `${clamped.top}px`;
  }

  public resetPosition(): void {
    this.customPos = null;
    this.boxEl.classList.remove('custom-pos');
    this.boxEl.style.left = '';
    this.boxEl.style.top = '';
    this.boxEl.style.removeProperty('--mbt-width');
    this.boxEl.style.setProperty('--mbt-height', `${DEFAULT_OVERLAY_HEIGHT}px`);
    this.resetPosBtnEl.classList.add('hidden');
    saveSettings({
      overlayWidth: undefined,
      overlayHeight: DEFAULT_OVERLAY_HEIGHT,
      overlayLeft: undefined,
      overlayTop: undefined
    }).catch(() => {});
  }

  public showNotice(message: string, durationMs = 4200): void {
    this.noticeEl.textContent = message;
    this.noticeEl.classList.remove('hidden');
    if (this.noticeTimer) clearTimeout(this.noticeTimer);
    this.noticeTimer = setTimeout(() => {
      this.noticeEl.classList.add('hidden');
      this.noticeTimer = null;
    }, durationMs);
  }

  public isPictureInPictureSupported(): boolean {
    return Boolean(window.documentPictureInPicture?.requestWindow);
  }

  /**
   * Opens or closes an Always-on-Top Document Picture-in-Picture window
   * so subtitles stay visible even when switching to Notion, Docs, Figma, or VS Code!
   */
  private resetPipState(closeWindow: boolean): void {
    this.pipCaptionLookup?.dispose();
    this.pipCaptionLookup = null;
    this.pipCaptionSentenceTranslator?.dispose();
    this.pipCaptionSentenceTranslator = null;
    const pipWin = this.pipWindow;
    this.pipWindow = null;
    this.pipRootEl = null;
    this.pendingPipScroll = null;
    this.pipScrollEl = null;
    this.pipJumpBtnEl = null;
    if (closeWindow && pipWin && !pipWin.closed) {
      pipWin.close();
    }
    this.syncBoxVisibility();
    this.renderSegmentsFull();
  }

  public async togglePictureInPicture(): Promise<boolean> {
    if (this.pipWindow && !this.pipWindow.closed) {
      this.resetPipState(true);
      return false;
    }

    if (!this.isPictureInPictureSupported()) {
      const isEn = this.settings.uiLocale === 'en';
      this.showNotice(
        isEn
          ? 'Pop-out window (Document PiP) is not available in this browser.'
          : 'Không thể tách cửa sổ nổi — trình duyệt này chưa hỗ trợ Document PiP.'
      );
      return false;
    }

    let pipWin: Window;
    try {
      pipWin = await window.documentPictureInPicture!.requestWindow({
        width: 620,
        height: 220
      });
    } catch {
      const isEn = this.settings.uiLocale === 'en';
      this.showNotice(
        isEn
          ? 'Could not open pop-out window. Click the "Pop out" button directly.'
          : 'Không thể mở cửa sổ nổi — hãy bấm trực tiếp nút "Tách cửa sổ".'
      );
      return false;
    }

    this.pipWindow = pipWin;
    this.pipAutoScroll = true;
    pipWin.document.title = 'Meeting Live Translation';

    const styleEl = pipWin.document.createElement('style');
    styleEl.textContent = `
      * { box-sizing: border-box; margin: 0; padding: 0; }
      body {
        font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "PingFang TC", "Noto Sans TC", sans-serif;
        background: ${this.settings.overlayBgColor || '#0f172a'};
        overflow: hidden;
      }
      ${SHARED_SUBTITLE_CSS}
    `;
    pipWin.document.head.appendChild(styleEl);

    const root = pipWin.document.createElement('div');
    root.className = 'mbt-pip-root';
    const scroll = pipWin.document.createElement('div');
    scroll.className = 'mbt-scroll';
    scroll.addEventListener('scroll', () => {
      const dist = scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight;
      this.pipAutoScroll = dist < 28;
      this.syncJumpButtonVisibility();
    });

    const pipJump = pipWin.document.createElement('button');
    pipJump.type = 'button';
    pipJump.className = 'mbt-jump-bottom hidden';
    pipJump.textContent = this.settings.uiLocale === 'en' ? '↓ Latest' : '↓ Mới nhất';
    pipJump.addEventListener('click', () => {
      this.scrollToLatest(true);
    });

    root.append(scroll, pipJump);
    pipWin.document.body.appendChild(root);

    this.pipRootEl = root;
    this.pipScrollEl = scroll;
    this.pipJumpBtnEl = pipJump;

    const lookup = new CaptionLookup(
      scroll,
      pipWin.document.body,
      () => this.settings,
      undefined,
      undefined,
      { getSourceUrl: () => window.location.href }
    );
    this.pipCaptionLookup = lookup;
    this.pipCaptionSentenceTranslator = new CaptionSentenceTranslator(
      scroll,
      pipWin.document.body,
      () => this.settings,
      { getSourceUrl: () => window.location.href }
    );
    pipWin.addEventListener('pagehide', () => {
      if (this.pipCaptionLookup !== lookup) return;
      this.resetPipState(false);
    });

    this.applyCssVars(root);
    this.syncBoxVisibility();
    this.rebuildAllInContainer(scroll, this.pipAutoScroll);
    this.syncJumpButtonVisibility();
    return true;
  }

  public syncVideoCue(cue: string): boolean {
    this.syncHostMount();
    const latest = this.segments[this.segments.length - 1];
    const source = normalizeForMatch(latest?.sourceText ?? '');
    const current = normalizeForMatch(cue);
    // Rolling captions can include the previous line or just the newest suffix.
    const active = Boolean(source && current && latest.translatedText &&
      (latest.status === 'done' || latest.status === 'draft') &&
      (source.endsWith(current) || current.endsWith(source)));
    this.setInActiveRoom(active);
    return this.hostEl.isConnected && !this.boxEl.classList.contains('hidden') &&
      this.segments.length > 0;
  }

  public setInActiveRoom(inRoom: boolean): void {
    if (this.inActiveRoom !== inRoom) {
      this.inActiveRoom = inRoom;
      this.syncBoxVisibility();
    }
  }

  public setCaptionContainerDetected(detected: boolean, customMessage?: string): void {
    this.syncHostMount();
    this.captionDetected = detected;
    if (this.segments.length > 0) return;

    const isEn = this.settings.uiLocale === 'en';
    this.pipBtnEl.textContent = isEn ? '⧉ Pop out' : '⧉ Tách cửa sổ';
    this.resetPosBtnEl.textContent = isEn ? '↺ Reset position' : '↺ Đặt lại vị trí';

    if (customMessage) {
      this.emptyTextEl.textContent = customMessage;
      this.emptyTextEl.classList.remove('hidden');
      this.emptyActionBtnEl.classList.add('hidden');
      return;
    }

    if (!detected && this.inActiveRoom) {
      const platform = this.callbacks.platformName || 'Meet';
      this.emptyTextEl.textContent = '';
      this.emptyTextEl.classList.add('hidden');
      this.emptyActionBtnEl.textContent = isEn
        ? `Turn on ${platform} captions (or press C)`
        : `Chưa bật phụ đề trên ${platform} — Nhấn vào đây hoặc phím C để bật`;
      this.emptyActionBtnEl.classList.remove('hidden');
    } else {
      this.emptyActionBtnEl.classList.add('hidden');
      this.emptyTextEl.classList.remove('hidden');
      this.emptyTextEl.textContent = isEn ? 'Waiting for captions...' : 'Đang chờ phụ đề...';
    }
  }

  private syncBoxVisibility(): void {
    this.syncHostMount();
    const pipActive = Boolean(this.pipWindow && !this.pipWindow.closed);
    if (!this.settings.showFloatingBox || !this.inActiveRoom || pipActive) {
      this.captionLookup.close();
      this.captionSentenceTranslator.close();
      this.boxEl.classList.add('hidden');
    } else {
      this.boxEl.classList.remove('hidden');
      if (this.customPos) {
        this.boxEl.classList.add('custom-pos');
        this.clampCurrentPositionToViewport();
        this.resetPosBtnEl.classList.remove('hidden');
      } else {
        this.boxEl.classList.remove('custom-pos');
        this.resetPosBtnEl.classList.add('hidden');
      }
    }
  }

  private applyCssVars(target: HTMLElement): void {
    const s = this.settings;
    const gapPx = s.wordSpacing === false ? 0 : (s.wordGapPx ?? 11);
    const clauseGapPx = s.clauseGapPx ?? 22;
    target.style.setProperty('--mbt-zh-size', `${s.zhFontSize}px`);
    target.style.setProperty('--mbt-pinyin-size', `${s.pinyinFontSize || 12}px`);
    target.style.setProperty('--mbt-pinyin-color', s.pinyinColor || 'inherit');
    target.style.setProperty('--mbt-gloss-size', `${s.glossFontSize || 11}px`);
    target.style.setProperty('--mbt-vi-size', `${s.viFontSize}px`);
    target.style.setProperty('--mbt-zh-color', s.zhColor || '#ffffff');
    target.style.setProperty('--mbt-high-color', s.highLevelColor || '#fbbf24');
    target.style.setProperty('--mbt-vi-color', s.viColor || '#cbd5e1');
    target.style.setProperty('--mbt-word-gap', `${gapPx}px`);
    target.style.setProperty('--mbt-clause-gap', `${clauseGapPx}px`);
    target.style.setProperty(
      '--mbt-bg-rgba',
      hexToRgba(s.overlayBgColor || '#0f172a', s.overlayOpacity ?? 0.88)
    );
    target.style.setProperty('--mbt-height', `${s.overlayHeight || DEFAULT_OVERLAY_HEIGHT}px`);
    if (s.overlayWidth && s.overlayWidth >= 280) {
      target.style.setProperty('--mbt-width', `${s.overlayWidth}px`);
    } else {
      target.style.removeProperty('--mbt-width');
    }
  }

  public applySettings(settings: CaptionSettings): void {
    void this.readings.refresh(settings.readingAppearance, () => {
      if (!this.disposed) this.renderSegmentsFull();
    });
    const prevVisualKey = this.visualSettingsKey;
    const nextVisualKey = this.computeVisualSettingsKey(settings);
    this.settings = settings;
    this.visualSettingsKey = nextVisualKey;

    if (typeof settings.overlayLeft === 'number' && typeof settings.overlayTop === 'number') {
      this.customPos = { left: settings.overlayLeft, top: settings.overlayTop };
    } else if (settings.overlayLeft === undefined && settings.overlayTop === undefined) {
      this.customPos = null;
    }

    this.applyCssVars(this.boxEl);
    if (this.callbacks.playerStyle) {
      this.hostEl.toggleAttribute('data-pair', settings.youtube?.lines === 2);
      this.boxEl.style.setProperty('--player-bottom', (settings.youtube?.bottom ?? 5) + '%');
      this.boxEl.style.setProperty('--player-opacity', String((settings.youtube?.opacity ?? 50) / 100));
    }
    if (this.pipRootEl && this.pipWindow && !this.pipWindow.closed) {
      this.applyCssVars(this.pipRootEl);
      this.pipWindow.document.body.style.background = settings.overlayBgColor || '#0f172a';
    }
    this.setCaptionContainerDetected(this.captionDetected);
    this.captionSentenceTranslator.applyAppearance();
    this.pipCaptionSentenceTranslator?.applyAppearance();
    this.syncBoxVisibility();
    this.syncJumpButtonVisibility();

    // Only rebuild existing DOM nodes if structural token/Pinyin/speaker settings actually changed!
    if (prevVisualKey !== nextVisualKey) {
      this.captionLookup.close();
      this.pipCaptionLookup?.close();
      this.renderSegmentsFull();
    }
  }

  public setSegments(segments: TranscriptSegment[]): void {
    this.segments = segments.slice(-300);
    this.renderSegmentsFull();
  }

  public upsertSegment(seg: TranscriptSegment): void {
    this.syncHostMount();
    const idx = this.segments.findIndex((s) => s.id === seg.id);
    if (idx >= 0) {
      const prev = this.segments[idx];
      // Skip duplicate updates completely — zero DOM churn, zero scroll disturbance!
      if (
        prev.sourceText === seg.sourceText &&
        prev.translatedText === seg.translatedText &&
        prev.speaker === seg.speaker &&
        prev.status === seg.status
      ) {
        return;
      }
      this.segments[idx] = seg;
    } else {
      this.segments.push(seg);
      if (this.segments.length > 300) {
        this.segments = this.segments.slice(-300);
      }
    }

    if (this.pipScrollEl && this.pipWindow && !this.pipWindow.closed) {
      this.patchSegmentInContainer(this.pipScrollEl, seg, this.pipAutoScroll);
    } else {
      this.patchSegmentInContainer(this.scrollEl, seg, this.autoScroll, this.emptyEl);
    }
    this.syncJumpButtonVisibility();
  }

  private getTokensCached(text: string): AnalyzedToken[] {
    const existing = this.tokenCache.get(text);
    if (existing) return existing;
    const computed = analyzeChineseSentence(text);
    this.tokenCache.set(text, computed);
    if (this.tokenCache.size > 600) {
      const firstKey = this.tokenCache.keys().next().value;
      if (firstKey) this.tokenCache.delete(firstKey);
    }
    return computed;
  }

  private shouldRenderChineseRuby(text: string): boolean {
    const src = this.settings.sourceLang || 'zh-TW';
    if (!src.startsWith('zh') && src !== 'auto') {
      return false;
    }
    return /[\u4e00-\u9fff]/.test(text) && !/[\u3040-\u30ff]/.test(text);
  }

  private populateSourceWrap(srcWrap: HTMLElement, sourceText: string): void {
    const doc = srcWrap.ownerDocument || document;
    const previousChild = srcWrap.firstElementChild as HTMLElement | null;

    if (this.shouldRenderChineseRuby(sourceText)) {
      const zhLine = doc.createElement('div');
      zhLine.className = `mbt-zh-line ${
        this.settings.pinyinPosition === 'below' ? 'pinyin-below' : ''
      }`;
      const targetLang = this.settings.targetLang || 'vi';
      let lineHasGloss = false;

      const tokens = this.getTokensCached(sourceText);
      tokens.forEach((tok, tIdx) => {
        if (!tok.isChineseWord) {
          const punct = doc.createElement('span');
          const isClausePunct = CLAUSE_PUNCT_RE.test(tok.surface.trim());
          const isLastToken = tIdx === tokens.length - 1;
          punct.className = isClausePunct
            ? `mbt-punct ${isLastToken ? 'is-last' : ''}`
            : 'mbt-word';
          punct.textContent = tok.surface;
          zhLine.appendChild(punct);
          return;
        }

        const styleInfo = evaluateTokenVisualStyle(tok, this.settings, EMPTY_SET, EMPTY_SET);
        const wordEl = doc.createElement('span');
        wordEl.className = `mbt-word ${styleInfo.colorType === 'high' ? 'tier-high' : ''}`;

        this.readings.append(wordEl, tok, this.settings, styleInfo.showPinyin, 'mbt');

        markLookupToken(
          wordEl,
          tok.surface,
          tok.pinyin,
          this.settings.wordLookupMode,
          styleInfo.showLookup
        );
        const hz = doc.createElement('span');
        hz.className = 'mbt-hz';
        hz.textContent = tok.surface;
        wordEl.appendChild(hz);

        if (styleInfo.showInlineGloss) {
          lineHasGloss = true;
          wordEl.classList.add('has-word-gloss');
          const gKey = glossItemKey(tok.surface, tok.pinyin);
          wordEl.dataset.glossKey = gKey;
          const glossEl = doc.createElement('span');
          glossEl.className = 'mbt-gloss';
          const cached = this.inlineGloss.getCached(tok.surface, tok.pinyin, targetLang);
          if (cached !== undefined) {
            glossEl.textContent = cached;
          } else {
            this.inlineGloss.request(tok.surface, tok.pinyin, targetLang, (gloss) => {
              // Each occurrence has its own callback, even when the request is batched.
              glossEl.textContent = gloss;
            });
          }
          wordEl.appendChild(glossEl);
        }

        zhLine.appendChild(wordEl);
      });

      if (lineHasGloss) {
        zhLine.classList.add('has-gloss');
      }

      if (previousChild?.classList.contains('mbt-zh-line')) {
        // Preserve unchanged prefix token nodes during live speech updates so open lookup popups and focus do not drop.
        previousChild.className = zhLine.className;
        const previousTokens = Array.from(previousChild.children) as HTMLElement[];
        const nextTokens = Array.from(zhLine.children) as HTMLElement[];
        let prefix = 0;
        while (prefix < previousTokens.length && prefix < nextTokens.length) {
          const oldToken = previousTokens[prefix];
          const newToken = nextTokens[prefix];
          const oldHz = oldToken.querySelector('.mbt-hz');
          const newHz = newToken.querySelector('.mbt-hz');
          if (!oldHz && !newHz) {
            if (oldToken.className !== newToken.className || oldToken.textContent !== newToken.textContent) {
              break;
            }
          } else if (
            oldToken.className !== newToken.className ||
            oldHz?.textContent !== newHz?.textContent ||
            oldToken.querySelector('.mbt-py')?.textContent !== newToken.querySelector('.mbt-py')?.textContent ||
            oldToken.dataset.lookupWord !== newToken.dataset.lookupWord ||
            oldToken.dataset.lookupPinyin !== newToken.dataset.lookupPinyin ||
            oldToken.dataset.captionWord !== newToken.dataset.captionWord ||
            oldToken.dataset.glossKey !== newToken.dataset.glossKey
          ) {
            break;
          } else {
            const oldGloss = oldToken.querySelector<HTMLElement>('.mbt-gloss');
            const newGloss = newToken.querySelector<HTMLElement>('.mbt-gloss');
            if (oldGloss && newGloss && !oldGloss.textContent && newGloss.textContent) {
              oldGloss.textContent = newGloss.textContent;
            }
          }
          prefix += 1;
        }
        previousTokens.slice(prefix).forEach((token) => token.remove());
        previousChild.append(...nextTokens.slice(prefix));
      } else {
        srcWrap.replaceChildren(zhLine);
      }
    } else {
      const srcEl = doc.createElement('div');
      srcEl.className = 'mbt-plain-src';
      appendTextWithClauseGaps(srcEl, sourceText);
      srcWrap.replaceChildren(srcEl);
    }
  }

  private populateTranslationEl(viEl: HTMLElement, seg: TranscriptSegment): void {
    const hasTrans = Boolean(seg.translatedText);
    viEl.className = 'mbt-vi';
    viEl.classList.toggle('pending', !hasTrans && seg.status !== 'error');
    viEl.classList.toggle('translation-error', seg.status === 'error');
    viEl.classList.toggle('hidden', this.settings.showSentenceTranslation === false);
    if (hasTrans) {
      appendTextWithClauseGaps(viEl, seg.translatedText);
    } else if (seg.status === 'error') {
      viEl.textContent = this.settings.uiLocale === 'en' ? 'Translation unavailable' : 'Chưa dịch được';
    } else {
      viEl.textContent = '...';
    }
  }

  private buildSegmentItemNode(seg: TranscriptSegment): HTMLElement {
    const item = document.createElement('div');
    item.className = 'mbt-item';
    item.dataset.segId = seg.id;
    item.dataset.sourceText = seg.sourceText;

    const spkSig = this.settings.showSpeakerInOverlay ? seg.speaker || '' : '';
    item.dataset.srcSig = `${spkSig}||${seg.sourceText}`;
    item.dataset.transSig = `${seg.translatedText || ''}||${seg.status}`;

    const spk = document.createElement('div');
    spk.className = 'mbt-speaker';
    if (spkSig) {
      spk.textContent = spkSig;
    } else {
      spk.style.display = 'none';
    }
    item.appendChild(spk);

    const srcWrap = document.createElement('div');
    srcWrap.className = 'mbt-src-wrap';
    this.populateSourceWrap(srcWrap, seg.sourceText);
    item.appendChild(srcWrap);

    const vi = document.createElement('div');
    this.populateTranslationEl(vi, seg);
    item.appendChild(vi);

    return item;
  }

  private containerItemMaps = new WeakMap<HTMLElement, Map<string, HTMLElement>>();

  private getItemMap(container: HTMLElement): Map<string, HTMLElement> {
    let map = this.containerItemMaps.get(container);
    if (!map) {
      map = new Map();
      this.containerItemMaps.set(container, map);
    }
    return map;
  }

  private patchSegmentInContainer(
    container: HTMLDivElement,
    seg: TranscriptSegment,
    stickBottom: boolean,
    emptyNode?: HTMLDivElement
  ): void {
    const anchor = !stickBottom ? captureTopAnchor(container) : null;

    if (emptyNode) {
      emptyNode.classList.add('hidden');
    }

    const itemMap = this.getItemMap(container);
    let existing = itemMap.get(seg.id) ?? null;
    if (existing && existing.parentNode !== container) {
      itemMap.delete(seg.id);
      existing = null;
    }

    const spkSig = this.settings.showSpeakerInOverlay ? seg.speaker || '' : '';
    const nextSrcSig = `${spkSig}||${seg.sourceText}`;
    const nextTransSig = `${seg.translatedText || ''}||${seg.status}`;

    if (existing) {
      // Only touch source/Pinyin DOM if sourceText actually changed!
      if (existing.dataset.srcSig !== nextSrcSig) {
        existing.dataset.srcSig = nextSrcSig;
        existing.dataset.sourceText = seg.sourceText;
        const spkEl = existing.querySelector<HTMLElement>('.mbt-speaker');
        if (spkEl) {
          spkEl.textContent = spkSig;
          spkEl.style.display = spkSig ? '' : 'none';
        }
        const srcWrap = existing.querySelector<HTMLElement>('.mbt-src-wrap');
        if (srcWrap) {
          this.populateSourceWrap(srcWrap, seg.sourceText);
        }
      }
      // Only touch translation region when translation text/status changed!
      if (existing.dataset.transSig !== nextTransSig) {
        existing.dataset.transSig = nextTransSig;
        const viEl = existing.querySelector<HTMLElement>('.mbt-vi');
        if (viEl) {
          this.populateTranslationEl(viEl, seg);
        }
      }
    } else {
      const node = this.buildSegmentItemNode(seg);
      itemMap.set(seg.id, node);
      container.appendChild(node);
      while (itemMap.size > 300) {
        const oldestKey = itemMap.keys().next().value;
        if (oldestKey === undefined) break;
        const oldestNode = itemMap.get(oldestKey);
        itemMap.delete(oldestKey);
        oldestNode?.remove();
      }
    }

    if (stickBottom && container === this.pipScrollEl && this.pipWindow) {
      // One layout read per PiP frame, even when multiple translations arrive together.
      if (this.pendingPipScroll !== container) {
        this.pendingPipScroll = container;
        this.pipWindow.requestAnimationFrame(() => {
          if (this.pendingPipScroll !== container) return;
          this.pendingPipScroll = null;
          if (this.pipAutoScroll && !this.disposed) container.scrollTop = container.scrollHeight;
        });
      }
    } else if (stickBottom) {
      container.scrollTop = container.scrollHeight;
    } else if (anchor && container.contains(anchor.el)) {
      const containerTop = container.getBoundingClientRect().top;
      const newOffset = anchor.el.getBoundingClientRect().top - containerTop;
      const delta = newOffset - anchor.offset;
      if (Math.abs(delta) > 0.5) {
        container.scrollTop += delta;
      }
    }
  }

  private rebuildAllInContainer(
    container: HTMLDivElement,
    stickBottom: boolean,
    emptyNode?: HTMLDivElement
  ): void {
    const anchor = !stickBottom ? captureTopAnchor(container) : null;
    const prevScrollTop = container.scrollTop;
    const anchorSegId = anchor?.el.dataset.segId;
    const anchorOffset = anchor?.offset ?? 0;

    container.innerHTML = '';
    const itemMap = this.getItemMap(container);
    itemMap.clear();

    if (this.segments.length === 0) {
      if (emptyNode) {
        emptyNode.classList.remove('hidden');
        container.appendChild(emptyNode);
      }
      return;
    }

    if (emptyNode) emptyNode.classList.add('hidden');

    let restoredAnchorEl: HTMLElement | null = null;
    for (const seg of this.segments) {
      const node = this.buildSegmentItemNode(seg);
      itemMap.set(seg.id, node);
      if (anchorSegId && seg.id === anchorSegId) {
        restoredAnchorEl = node;
      }
      container.appendChild(node);
    }

    if (stickBottom) {
      container.scrollTop = container.scrollHeight;
    } else if (restoredAnchorEl) {
      container.scrollTop = prevScrollTop;
      const containerTop = container.getBoundingClientRect().top;
      const newOffset = restoredAnchorEl.getBoundingClientRect().top - containerTop;
      container.scrollTop += newOffset - anchorOffset;
    } else {
      container.scrollTop = prevScrollTop;
    }
  }

  private renderSegmentsFull(): void {
    if (this.pipScrollEl && this.pipWindow && !this.pipWindow.closed) {
      this.rebuildAllInContainer(this.pipScrollEl, this.pipAutoScroll);
    } else {
      this.rebuildAllInContainer(this.scrollEl, this.autoScroll, this.emptyEl);
    }
    this.syncJumpButtonVisibility();
  }
}
