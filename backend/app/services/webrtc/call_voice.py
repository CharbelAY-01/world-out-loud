"""Voice control DURING a helper call (the blind user cannot see the End call / Mute buttons).

While a call is active the phone's microphone belongs to the call, so the phone cannot run its own listener.
The server already receives that call audio; this module cuts it into short utterances (energy VAD) so they can
be transcribed and matched against three spoken commands only: end the call, mute, unmute (EN/FR, whole
utterance). Nothing is stored; everything else the user says is ignored here and only forwarded to the helper.
"""

from __future__ import annotations

import io
import re
import wave

import av
import numpy as np

from app.core.text import normalize

SR = 16000
FRAME = 320  # 20 ms


class CallUtteranceCutter:
    def __init__(
        self, on_db: float = -42.0, onset_frames: int = 3, hang_frames: int = 30, max_s: float = 4.0
    ):
        self._res = av.AudioResampler(format="s16", layout="mono", rate=SR)
        self.on_db, self.onset, self.hang = on_db, onset_frames, hang_frames
        self.max_frames = int(max_s * SR / FRAME)
        self._carry = np.zeros(0, np.int16)
        self._utt: list[np.ndarray] = []
        self._pre: list[np.ndarray] = []
        self._loud = self._quiet = 0
        self.in_speech = False
        self._skip = False

    def reset(self) -> None:
        self._carry = np.zeros(0, np.int16)
        self._utt, self._pre = [], []
        self._loud = self._quiet = 0
        self.in_speech = False
        self._skip = False

    def feed_pcm(self, pcm: np.ndarray) -> list[bytes]:
        """16 kHz mono int16 in; finished utterances out as WAV bytes."""
        out: list[bytes] = []
        self._carry = np.concatenate([self._carry, pcm.astype(np.int16)])
        while self._carry.size >= FRAME:
            f, self._carry = self._carry[:FRAME], self._carry[FRAME:]
            rms = float(np.sqrt(np.mean(f.astype(np.float32) ** 2))) / 32768.0
            db = 20 * np.log10(max(rms, 1e-9))
            loud = db > self.on_db
            if self._skip:  # inside a long stretch of talk: wait for a real pause before listening again
                self._quiet = 0 if loud else self._quiet + 1
                if self._quiet >= self.hang:
                    self._skip, self._quiet = False, 0
                continue
            if not self.in_speech:
                self._pre = [*self._pre[-9:], f]
                self._loud = self._loud + 1 if loud else 0
                if self._loud >= self.onset:
                    self.in_speech, self._utt, self._quiet = True, list(self._pre), 0
                continue
            self._utt.append(f)
            self._quiet = 0 if loud else self._quiet + 1
            if len(self._utt) >= self.max_frames:  # too long for a command: talk to the helper
                self.in_speech, self._utt, self._loud, self._skip = False, [], 0, True
                continue
            if self._quiet >= self.hang:
                voiced = len(self._utt) - self._quiet
                if voiced >= 15:  # 0.3 s .. 4 s: a short command
                    out.append(to_wav(np.concatenate(self._utt)))
                self.in_speech, self._utt, self._loud = False, [], 0
        return out

    def feed_frame(self, frame: av.AudioFrame) -> list[bytes]:
        out: list[bytes] = []
        for r in self._res.resample(frame):
            out += self.feed_pcm(r.to_ndarray().reshape(-1))
        return out


def to_wav(pcm: np.ndarray) -> bytes:
    b = io.BytesIO()
    with wave.open(b, "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(SR)
        w.writeframes(pcm.astype("<i2").tobytes())
    return b.getvalue()


_FILLER = r"(please|ok|okay|now|the|s il te plait|s il vous plait|stp|maintenant|world out loud)"
_RULES = {
    "end": r"(end|stop|finish|close) (the )?call|hang up|hangup|raccroche(r)?|termine(r)? l appel|fin de l appel|"
    r"arrete(r)? l appel",
    # Whisper writes a lone "mute" as "muted" / "mute it" / "mute the call" (live test 2026-11-16)
    "mute": r"mute(d)?( me| it| call| my (mic|microphone)| (mic|microphone))?|turn off my (mic|microphone)|"
    r"coupe(r)? (mon |le )?micro|micro coupe|mets? (moi )?en sourdine|sourdine",
    "unmute": r"un ?mute(d)?( me| it| call| my (mic|microphone)| (mic|microphone))?|"
    r"turn on my (mic|microphone)|reactive(r)? (mon |le )?micro|remets? (mon |le )?micro|enleve(r)? la sourdine",
}


def parse_call_command(text: str) -> str | None:
    t = f" {normalize(text)} "
    t = re.sub(rf" {_FILLER}(?= )", " ", t)
    t = re.sub(r"\s+", " ", t).strip()  # removed fillers leave double spaces ("end  call" never matched)
    for cmd, pat in _RULES.items():
        if re.fullmatch(f"(?:{pat})", t):
            return cmd
    return None
