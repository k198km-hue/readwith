/**
 * Browser text-to-speech. The app reads the sentence aloud; no audio leaves
 * the device for this part.
 */

export function speechSupported(): boolean {
  return typeof window !== 'undefined' && 'speechSynthesis' in window && typeof SpeechSynthesisUtterance !== 'undefined';
}

export function stopSpeaking(): void {
  if (!speechSupported()) return;
  try {
    window.speechSynthesis.cancel();
  } catch {
    // ignore
  }
}

function pickVoice(langTag: string): SpeechSynthesisVoice | null {
  const voices = window.speechSynthesis.getVoices();
  if (voices.length === 0) return null;
  const wanted = langTag.toLowerCase().replace('_', '-');
  const prefix = wanted.split('-')[0]!;
  const exact = voices.find((v) => v.lang.toLowerCase().replace('_', '-') === wanted);
  if (exact) return exact;
  const sameLanguage = voices.filter((v) => v.lang.toLowerCase().startsWith(prefix));
  return sameLanguage.find((v) => v.localService) ?? sameLanguage[0] ?? null;
}

export interface SpeakOptions {
  langTag: string;
  rate?: number;
  onStart?: () => void;
  onEnd?: () => void;
}

/** Returns false when the browser has no speech synthesis at all. */
export function speak(text: string, options: SpeakOptions): boolean {
  if (!speechSupported()) {
    options.onEnd?.();
    return false;
  }
  try {
    window.speechSynthesis.cancel();
    const utterance = new SpeechSynthesisUtterance(text);
    utterance.lang = options.langTag;
    utterance.rate = options.rate ?? 0.8;
    utterance.pitch = 1;
    const voice = pickVoice(options.langTag);
    if (voice) utterance.voice = voice;
    let ended = false;
    const finish = (): void => {
      if (ended) return;
      ended = true;
      options.onEnd?.();
    };
    utterance.onstart = () => options.onStart?.();
    utterance.onend = finish;
    utterance.onerror = finish;
    window.speechSynthesis.speak(utterance);
    return true;
  } catch {
    options.onEnd?.();
    return false;
  }
}
