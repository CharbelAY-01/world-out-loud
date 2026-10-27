import { useEffect, useState } from "react";
import type { Language } from "@wol/shared-types";
import { hasSpeechSynthesis, listVoices, pickVoice } from "./speech";

/** Installed Web Speech voices (they load asynchronously on Chrome / Android). */
export function useVoices(): SpeechSynthesisVoice[] {
  const [voices, setVoices] = useState<SpeechSynthesisVoice[]>(() => listVoices());
  useEffect(() => {
    if (!hasSpeechSynthesis()) return;
    const update = () => setVoices(listVoices());
    update();
    window.speechSynthesis.addEventListener?.("voiceschanged", update);
    return () => window.speechSynthesis.removeEventListener?.("voiceschanged", update);
  }, []);
  return voices;
}

/**
 * Whether an answer in `lang` can be spoken. If the browser lists voices but none for this language we do
 * NOT speak (a wrong-language voice would mispronounce everything); an empty list means "not reported yet",
 * in which case the browser's default for the utterance language is used.
 */
export function speechSupportFor(available: boolean, voices: { lang: string; voiceURI: string; name: string }[], lang: Language): "ok" | "no-tts" | "no-voice" {
  if (!available) return "no-tts";
  if (voices.length && !pickVoice(voices, lang)) return "no-voice";
  return "ok";
}
