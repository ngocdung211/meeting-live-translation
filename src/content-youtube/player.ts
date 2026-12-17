import type { CaptionSettings } from '../shared/content-settings';

// Player geometry and visibility must never overwrite meeting preferences.
export function playerSettings(s: CaptionSettings): CaptionSettings {
  const video = s.youtube;
  const size = video?.fontSize ?? 20;
  return {
    ...s,
    overlayLeft: undefined, overlayTop: undefined,
    showFloatingBox: video?.enabled !== false,
    showPinyin: video?.pinyin ?? true,
    readingAppearance: { ...s.readingAppearance, captionHanViet: !!video?.hanViet },
    zhFontSize: size, viFontSize: Math.round(size * 0.9),
    zhColor: '#ffffff', viColor: '#ffffff',
    showSpeakerInOverlay: false,
    showInlineGloss: false,
    showSentenceTranslation: true,
    pinyinPosition: 'above',
    wordGapPx: 4, clauseGapPx: 6
  };
}

export const PLAYER_STYLE = `
  :host { pointer-events: none; }
  .mbt-box {
    position: absolute;
    inset: auto 4% max(var(--player-bottom), var(--controls, 62px));
    width: auto;
    height: auto;
    min-width: 0;
    min-height: 0;
    max-height: calc(100% - max(var(--player-bottom), var(--controls, 62px)));
    transform: none;
    background: none;
    backdrop-filter: none;
    -webkit-backdrop-filter: none;
    box-shadow: none;
    border: 0;
    border-radius: 0;
    overflow: hidden;
    text-align: center;
    text-shadow: 0 1px 3px #000, 0 0 3px #000;
  }
  :host-context(.ytp-autohide) .mbt-box { --controls: 4px; }
  .mbt-box > :not(.mbt-scroll), .mbt-empty, .mbt-vi.pending,
  .mbt-item:not(:last-child), :host([data-pair]) .mbt-item:not(:nth-last-child(-n+2)) { display:none; }
  :host([data-pair]) .mbt-item:nth-last-child(2) { display:flex; }
  .mbt-scroll { flex: 0 1 auto; padding: 0; gap: 5px; height: auto; overflow: hidden; }
  .mbt-item { align-items:center; border:0; padding:0; gap:2px; }
  .mbt-src-wrap, .mbt-vi {
    max-width:100%; padding:2px 8px; margin:0; box-sizing:border-box;
    border-radius:4px; background:rgb(0 0 0 / var(--player-opacity));
  }
  .mbt-zh-line { justify-content:center; row-gap:2px; }
  [data-lookup-word], .mbt-lookup { pointer-events:auto; }
`;
