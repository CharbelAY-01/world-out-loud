import { useEffect, useRef, useState } from "react";
import { Square, Volume2 } from "lucide-react";
import { Button } from "@wol/ui";
import { useApp } from "../state/AppContext";

/**
 * Optional "Hear instructions": speaks a short summary with the browser's speech synthesis, started by the
 * user's tap (browsers block speech that is not started by a gesture). Screen readers do not need it - the
 * same information is on the page as text. Hidden when the browser has no speech synthesis.
 */
export function HearInstructions({ text }: { text: string }) {
  const { t, speech, prefs } = useApp();
  const [speaking, setSpeaking] = useState(false);
  const speakingRef = useRef(false);
  speakingRef.current = speaking;
  // leaving the screen stops the instructions
  useEffect(
    () => () => {
      if (speakingRef.current) speech.stop();
    },
    [speech],
  );
  if (!speech.available) return null;
  return (
    <Button
      variant="secondary"
      size="lg"
      className="w-full"
      onClick={() => {
        if (speaking) {
          speech.stop();
          setSpeaking(false);
          return;
        }
        speech.unlock();
        setSpeaking(true);
        speech.speakAnswer(text, prefs.lang, { onEnd: () => setSpeaking(false) });
      }}
      icon={speaking ? <Square size={20} aria-hidden="true" /> : <Volume2 size={20} aria-hidden="true" />}
    >
      {speaking ? t("welcome.stopHearing") : t("welcome.hear")}
    </Button>
  );
}
