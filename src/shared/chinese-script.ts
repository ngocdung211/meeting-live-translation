import * as OpenCCT2CN from 'opencc-js/t2cn';

let toSimplifiedTaiwanFn: ((text: string) => string) | null = null;
let toSimplified1To1Fn: ((text: string) => string) | null = null;

/**
 * Converts Traditional (Taiwan) text to Simplified Chinese using OpenCC phrase rules.
 * Lazily initializes the converter on first use so startup stays cheap.
 */
export function toSimplifiedFromTaiwan(text: string): string {
  if (!toSimplifiedTaiwanFn) {
    toSimplifiedTaiwanFn = OpenCCT2CN.Converter({ from: 'tw', to: 'cn' });
  }
  return toSimplifiedTaiwanFn(text);
}

/**
 * Converts Traditional text to Simplified Chinese character-by-character (`from: 't'`),
 * returning the original text if OpenCC changes the Unicode character count.
 */
export function toSimplified1To1(text: string): string {
  try {
    if (!toSimplified1To1Fn) {
      toSimplified1To1Fn = OpenCCT2CN.Converter({ from: 't', to: 'cn' });
    }
    const converted = toSimplified1To1Fn(text);
    return Array.from(converted).length === Array.from(text).length ? converted : text;
  } catch {
    return text;
  }
}
