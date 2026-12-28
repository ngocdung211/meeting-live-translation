// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  extractSentenceAtOffset,
  hitTestChineseAtPoint,
  hitTestSentenceAtPoint
} from '../src/content-web/caret-hit-test';
import { isExcludedWebTarget } from '../src/content-web/exclusions';

afterEach(() => {
  vi.restoreAllMocks();
  document.body.replaceChildren();
});

describe('Web Learning DOM exclusions', () => {
  it('excludes extension Shadow DOM hosts, Meet/YouTube Caption Surfaces, editable fields, code, and ruby phonetic text', () => {
    const overlayHost = document.createElement('div');
    overlayHost.id = 'mbt-overlay-host';
    const overlayShadow = overlayHost.attachShadow({ mode: 'open' });
    const overlaySpan = document.createElement('span');
    overlaySpan.textContent = '潛力';
    overlayShadow.append(overlaySpan);

    const webHost = document.createElement('div');
    webHost.id = 'mbt-web-learning-host';
    const webShadow = webHost.attachShadow({ mode: 'open' });
    const webSpan = document.createElement('span');
    webSpan.textContent = '潛力';
    webShadow.append(webSpan);

    const meetRegion = document.createElement('div');
    meetRegion.setAttribute('role', 'region');
    meetRegion.setAttribute('aria-label', 'Captions');
    const meetText = document.createElement('span');
    meetText.textContent = '大家好';
    meetRegion.append(meetText);

    const ytWindow = document.createElement('div');
    ytWindow.className = 'ytp-caption-window-container';
    const ytSeg = document.createElement('span');
    ytSeg.className = 'ytp-caption-segment';
    ytSeg.textContent = '歡迎來到頻道';
    ytWindow.append(ytSeg);

    const input = document.createElement('input');
    const editable = document.createElement('div');
    editable.setAttribute('contenteditable', 'true');
    const editableChild = document.createElement('span');
    editableChild.textContent = '編輯中';
    editable.append(editableChild);

    const code = document.createElement('code');
    code.textContent = 'const x = "中文";';

    const ruby = document.createElement('ruby');
    const rt = document.createElement('rt');
    rt.textContent = 'qián';
    ruby.append('潛', rt);

    document.body.append(overlayHost, webHost, meetRegion, ytWindow, input, editable, code, ruby);

    expect(isExcludedWebTarget(overlaySpan, window)).toBe(true);
    expect(isExcludedWebTarget(webSpan, window)).toBe(true);
    expect(isExcludedWebTarget(meetText, window)).toBe(true);
    expect(isExcludedWebTarget(ytSeg, window)).toBe(true);
    expect(isExcludedWebTarget(input, window)).toBe(true);
    expect(isExcludedWebTarget(editableChild, window)).toBe(true);
    expect(isExcludedWebTarget(code.firstChild, window)).toBe(true);
    expect(isExcludedWebTarget(rt.firstChild, window)).toBe(true);
    expect(isExcludedWebTarget(ruby.firstChild, window)).toBe(false);
  });

  it('keeps ordinary YouTube page text (titles, descriptions, comments) lookup-capable', () => {
    const title = document.createElement('h1');
    title.id = 'title';
    title.textContent = '台灣科技新聞';

    const desc = document.createElement('div');
    desc.id = 'description';
    desc.textContent = '深入探討人工智慧發展';

    const comment = document.createElement('div');
    comment.id = 'comments';
    const commentText = document.createElement('span');
    commentText.textContent = '很有潛力的技術';
    comment.append(commentText);

    document.body.append(title, desc, comment);

    expect(isExcludedWebTarget(title.firstChild, window)).toBe(false);
    expect(isExcludedWebTarget(desc.firstChild, window)).toBe(false);
    expect(isExcludedWebTarget(commentText.firstChild, window)).toBe(false);
  });
});

describe('Caret hit-testing', () => {
  it('hits Han characters via caretPositionFromPoint and joins contiguous inline text while skipping <rt>', () => {
    const p = document.createElement('p');
    p.innerHTML = '這是一個<ruby>潛<rt>qián</rt></ruby><a href="#">力</a>很大的市場。';
    document.body.append(p);

    const anchorText = p.querySelector('a')!.firstChild as Text;
    vi.spyOn(document, 'elementFromPoint').mockReturnValue(p.querySelector('a'));
    Object.defineProperty(document, 'caretPositionFromPoint', {
      configurable: true,
      value: () => ({ offsetNode: anchorText, offset: 0 })
    });

    const hit = hitTestChineseAtPoint(document, 100, 50);
    expect(hit).not.toBeNull();
    expect(hit!.text).toBe('這是一個潛力很大的市場。');
    expect(hit!.text[hit!.anchorOffset]).toBe('力');
    expect(hit!.contextSentence).toBe('這是一個潛力很大的市場。');

    const spanRange = hit!.createSpanRange(hit!.anchorOffset - 1, hit!.anchorOffset + 1);
    expect(spanRange?.startContainer.nodeValue).toBe('潛');
    expect(spanRange?.endContainer.nodeValue).toBe('力');
  });

  it('falls back to caretRangeFromPoint and resolves right-half caret offset via character rects', () => {
    const p = document.createElement('p');
    p.textContent = '潛力市場';
    document.body.append(p);
    const textNode = p.firstChild as Text;

    vi.spyOn(document, 'elementFromPoint').mockReturnValue(p);
    Object.defineProperty(document, 'caretPositionFromPoint', {
      configurable: true,
      value: undefined
    });
    Object.defineProperty(document, 'caretRangeFromPoint', {
      configurable: true,
      value: () => {
        const r = document.createRange();
        r.setStart(textNode, 1);
        r.collapse(true);
        return r;
      }
    });

    const origCreateRange = document.createRange.bind(document);
    vi.spyOn(document, 'createRange').mockImplementation(() => {
      const range = origCreateRange();
      range.getBoundingClientRect = () => {
        if (range.startOffset === 0 && range.endOffset === 1) {
          return { left: 10, top: 20, right: 30, bottom: 40, width: 20, height: 20 } as DOMRect;
        }
        if (range.startOffset === 1 && range.endOffset === 2) {
          return { left: 30, top: 20, right: 50, bottom: 40, width: 20, height: 20 } as DOMRect;
        }
        return { left: 10, top: 20, right: 50, bottom: 40, width: 40, height: 20 } as DOMRect;
      };
      return range;
    });

    // Pointer is at x=26 (right half of '潛', whose rect is [10..30]), even though caret offset is 1
    const hit = hitTestChineseAtPoint(document, 26, 30);
    expect(hit).not.toBeNull();
    expect(hit!.text[hit!.anchorOffset]).toBe('潛');

    // Pointer far away in empty margin whitespace (x=300) should return null
    const miss = hitTestChineseAtPoint(document, 300, 30);
    expect(miss).toBeNull();
  });

  it('returns null on non-Han text or excluded targets', () => {
    const p = document.createElement('p');
    p.textContent = 'Hello world';
    document.body.append(p);
    const textNode = p.firstChild as Text;

    vi.spyOn(document, 'elementFromPoint').mockReturnValue(p);
    Object.defineProperty(document, 'caretPositionFromPoint', {
      configurable: true,
      value: () => ({ offsetNode: textNode, offset: 2 })
    });

    expect(hitTestChineseAtPoint(document, 20, 20)).toBeNull();
  });

  it('extracts non-Chinese sentence at pointer while protecting abbreviations and decimals, keeping hitTestChineseAtPoint Chinese-only', () => {
    const p = document.createElement('p');
    p.textContent =
      'Intro sentence. Dr. Smith visited the U.S. office and grew revenue by 3.14% (e.g. Q4 sales). "Next sentence!"';
    document.body.append(p);
    const textNode = p.firstChild as Text;

    vi.spyOn(document, 'elementFromPoint').mockReturnValue(p);
    Object.defineProperty(document, 'caretPositionFromPoint', {
      configurable: true,
      value: () => ({ offsetNode: textNode, offset: p.textContent!.indexOf('revenue') })
    });

    expect(hitTestChineseAtPoint(document, 40, 20)).toBeNull();
    const hit = hitTestSentenceAtPoint(document, 40, 20);
    expect(hit).not.toBeNull();
    expect(hit!.sentence).toBe(
      'Dr. Smith visited the U.S. office and grew revenue by 3.14% (e.g. Q4 sales).'
    );

    expect(
      extractSentenceAtOffset('He said "Hello world." Next sentence here.', 30)
    ).toBe('Next sentence here.');
    expect(extractSentenceAtOffset('He said "Hello world." Next sentence here.', 10)).toBe(
      'He said "Hello world."'
    );

    // Pure whitespace text node returns null
    const ws = document.createElement('p');
    ws.textContent = '   ';
    document.body.append(ws);
    Object.defineProperty(document, 'caretPositionFromPoint', {
      configurable: true,
      value: () => ({ offsetNode: ws.firstChild as Text, offset: 1 })
    });
    expect(hitTestSentenceAtPoint(document, 40, 20)).toBeNull();
  });
});
