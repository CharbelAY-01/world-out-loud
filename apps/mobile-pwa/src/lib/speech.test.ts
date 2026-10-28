import { describe, expect, it } from "vitest";
import { pickVoice, SpeechScheduler } from "./speech";
import { FakeSynth } from "../test-fixtures";

describe("proactive notice scheduling", () => {
  const setup = (now = { t: 0 }) => {
    const synth = new FakeSynth();
    const s = new SpeechScheduler(synth, { cooldownMs: 30000, maxQueueAgeMs: 10000, now: () => now.t });
    return { synth, s, now };
  };

  it("speaks a notice when idle", () => {
    const { synth, s } = setup();
    expect(s.offerNotice("New readable text appeared.", "en")).toBe("spoken");
    expect(synth.spoken).toEqual(["New readable text appeared."]);
  });

  it("never interrupts an answer: the notice is queued and played after the answer ends", () => {
    const { synth, s } = setup();
    s.speakAnswer("The sign says EXIT.", "en");
    const cancelsBefore = synth.cancelled;
    expect(s.offerNotice("A door-like object is visible.", "en")).toBe("queued");
    expect(synth.cancelled).toBe(cancelsBefore); // answer was not cancelled
    expect(synth.spoken).toEqual(["The sign says EXIT."]);
    synth.end(); // answer finishes
    expect(synth.spoken).toEqual(["The sign says EXIT.", "A door-like object is visible."]);
  });

  it("only the newest queued notice waits; stale ones are dropped", () => {
    const { synth, s, now } = setup();
    s.speakAnswer("Answer.", "en");
    s.offerNotice("Notice one.", "en");
    s.offerNotice("Notice two.", "en");
    now.t = 20000; // answer was long; queued notice is now 20 s old
    synth.end();
    expect(synth.spoken).toEqual(["Answer."]);
    expect(s.pending).toBeNull();
    expect(s.dropped).toBeGreaterThanOrEqual(1);
  });

  it("an answer interrupts a notice (answers have priority)", () => {
    const { synth, s } = setup();
    s.offerNotice("New readable text appeared.", "en");
    s.speakAnswer("The sign says EXIT.", "en");
    expect(s.speaking).toBe("answer");
    expect(synth.spoken.at(-1)).toBe("The sign says EXIT.");
  });

  it("does not talk over the user while they are recording a question", () => {
    const { synth, s } = setup();
    s.setUserBusy(true);
    expect(s.offerNotice("Notice.", "en")).toBe("queued");
    expect(synth.spoken).toEqual([]);
    s.setUserBusy(false);
    expect(synth.spoken).toEqual(["Notice."]);
  });

  it("cuts a notice that is playing when the user starts speaking", () => {
    const { s } = setup();
    s.offerNotice("Notice.", "en");
    s.setUserBusy(true);
    expect(s.speaking).toBeNull();
  });

  it("drops duplicates within the cooldown, allows them after", () => {
    const { synth, s, now } = setup();
    s.offerNotice("A door-like object is visible.", "en");
    synth.end();
    now.t = 5000;
    expect(s.offerNotice("A door-like object is visible.", "en")).toBe("dropped-duplicate");
    now.t = 31000;
    expect(s.offerNotice("A door-like object is visible.", "en")).toBe("spoken");
  });

  it("mute drops notices and silences a playing one, but answers still speak", () => {
    const { synth, s } = setup();
    s.offerNotice("Notice.", "en");
    s.setMuted(true);
    expect(s.speaking).toBeNull();
    expect(s.offerNotice("Another.", "en")).toBe("dropped-muted");
    expect(s.speakAnswer("Answer.", "en")).toBe(true);
    expect(synth.spoken.at(-1)).toBe("Answer.");
  });

  it("without speech synthesis nothing is spoken and callers get a fallback signal", () => {
    const s = new SpeechScheduler(null);
    expect(s.available).toBe(false);
    expect(s.speakAnswer("x", "en")).toBe(false);
    expect(s.offerNotice("x", "en")).toBe("dropped-unavailable");
  });
});

describe("voice selection", () => {
  const voices = [
    { name: "Google US English", lang: "en-US", voiceURI: "g-en", localService: false },
    { name: "Samantha", lang: "en_US", voiceURI: "sam", localService: true },
    { name: "Thomas", lang: "fr-FR", voiceURI: "thomas", localService: true },
  ];
  it("picks a voice whose lang starts with the language", () => {
    expect(pickVoice(voices, "fr")?.voiceURI).toBe("thomas");
    expect(pickVoice(voices, "en")?.voiceURI).toBe("sam"); // local preferred
  });
  it("honours the user's choice only within the language", () => {
    expect(pickVoice(voices, "en", "g-en")?.voiceURI).toBe("g-en");
    expect(pickVoice(voices, "en", "thomas")?.voiceURI).toBe("sam");
  });
  it("null when no voice exists for the language", () => {
    expect(pickVoice(voices.slice(0, 2), "fr")).toBeNull();
  });
});

describe("answer replacement", () => {
  it("a new answer replacing an old one does not let a queued notice sneak in between", () => {
    const synth = new FakeSynth();
    const s = new SpeechScheduler(synth, { now: () => 0 });
    s.speakAnswer("First answer.", "en");
    s.offerNotice("Notice.", "en");
    s.speakAnswer("Second answer.", "en");
    expect(synth.spoken).toEqual(["First answer.", "Second answer."]);
    synth.end();
    expect(synth.spoken).toEqual(["First answer.", "Second answer.", "Notice."]);
  });
});

describe("status speech (calls / connection)", () => {
  it("critical statuses interrupt an answer; non-critical ones never do", () => {
    const synth = new FakeSynth();
    const s = new SpeechScheduler(synth);
    s.speakAnswer("Long answer.", "en");
    expect(s.speakStatus("Camera connected.", "en")).toBe(false);
    expect(synth.spoken).toEqual(["Long answer."]);
    expect(s.speakStatus("Your helper wants to talk. Accept or decline.", "en", true)).toBe(true);
    expect(synth.spoken).toEqual(["Long answer.", "Your helper wants to talk. Accept or decline."]);
    expect(s.speaking).toBe("status");
  });
  it("non-critical statuses are not spoken over the user's own recording", () => {
    const synth = new FakeSynth();
    const s = new SpeechScheduler(synth);
    s.setUserBusy(true);
    expect(s.speakStatus("Connection restored.", "en")).toBe(false);
    expect(s.speakStatus("The call has ended.", "en", true)).toBe(true);
  });
  it("no synthesizer: returns false", () => {
    expect(new SpeechScheduler(null).speakStatus("x", "en", true)).toBe(false);
  });
});
