import { useEffect } from "react";

/**
 * Audible ring for the helper while a phone user is calling. Browsers only allow sound after the page has been
 * interacted with, so one shared AudioContext is created and resumed on the helper's first click / key press
 * (sign-in counts); a fresh context per chime (the old way) usually stayed silent.
 */
let ctx: AudioContext | null = null;
let unlockInstalled = false;

function audioContext(): AudioContext | null {
  if (ctx) return ctx;
  const AC =
    window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!AC) return null;
  try {
    ctx = new AC();
  } catch {
    ctx = null;
  }
  return ctx;
}

export function installSoundUnlock(): void {
  if (unlockInstalled || typeof document === "undefined") return;
  unlockInstalled = true;
  const unlock = () => {
    const c = audioContext();
    if (c && c.state !== "running") void c.resume().catch(() => undefined);
  };
  document.addEventListener("pointerdown", unlock, { capture: true });
  document.addEventListener("keydown", unlock, { capture: true });
}

/** One ring: two short double tones, like a phone. Silent (no error) when the browser still blocks sound. */
export function ringOnce(volume = 0.25): boolean {
  try {
    const c = audioContext();
    if (!c || c.state !== "running") return false;
    const g = c.createGain();
    g.gain.value = volume;
    g.connect(c.destination);
    const t0 = c.currentTime;
    [0, 0.5].forEach((start) => {
      [660, 880].forEach((hz) => {
        const o = c.createOscillator();
        o.frequency.value = hz;
        o.connect(g);
        o.start(t0 + start);
        o.stop(t0 + start + 0.35);
      });
    });
    setTimeout(() => g.disconnect(), 1500);
    return true;
  } catch {
    return false; // sound is optional; the banner, title and screen-reader alert are always shown
  }
}

/** While ``active``: ring every 2.5 s and flash the tab title, so a helper looking elsewhere notices. */
export function useRinger(active: boolean, title = "📞 Call from the user"): void {
  useEffect(() => {
    if (!active) return;
    const original = document.title;
    let on = false;
    const tick = () => {
      ringOnce();
      on = !on;
      document.title = on ? title : original;
    };
    tick();
    const t = setInterval(tick, 2500);
    return () => {
      clearInterval(t);
      document.title = original;
    };
  }, [active, title]);
}
