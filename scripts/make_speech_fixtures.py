"""Generate spoken-question WAV fixtures (EN + FR) with local, free TTS engines for ASR testing.

* English: Windows built-in SAPI voices (Microsoft David / Zira) via PowerShell System.Speech.
* French: Piper (MIT) with rhasspy/piper-voices fr_FR-siwis-medium (CC-BY 4.0) and fr_FR-upmc-medium
  (CC-BY-SA 4.0, 2 speakers).
Noisy copies (SNR 10 dB, white noise) are also written. Synthetic voices exercise the pipeline; they are
NOT a substitute for real users' accents (see docs/qa/METRICS.md caveats).

    .venv-tools\\Scripts\\python scripts\\make_speech_fixtures.py   (needs: pip install piper-tts numpy)
"""

from __future__ import annotations

import json
import subprocess
import sys
import wave
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / "datasets" / "speech_fixtures"

QUESTIONS = {
    "en": [
        ("en_sign", "What does the sign say?", "read_text"),
        ("en_passed", "What was written on the door I just passed?", "read_text"),
        ("en_front", "What's in front of me?", "describe"),
        ("en_door", "Is there a door?", "find_object"),
        ("en_safe", "Is it safe to cross?", "safety"),
        ("en_who", "Who is standing in front of me?", "identity"),
        ("en_minutes", "What did the sign say two minutes ago?", "read_text"),
        ("en_chairs", "How many chairs are there?", "count"),
    ],
    "fr": [
        ("fr_sign", "Qu'est-ce qui est écrit sur le panneau ?", "read_text"),
        ("fr_passed", "Qu'est-ce qui était écrit sur la porte que je viens de passer ?", "read_text"),
        ("fr_front", "Qu'est-ce qu'il y a devant moi ?", "describe"),
        ("fr_door", "Y a-t-il une porte ?", "find_object"),
        ("fr_safe", "Est-ce que je peux traverser ?", "safety"),
        ("fr_who", "Qui est devant moi ?", "identity"),
        ("fr_minutes", "Qu'est-ce que disait le panneau il y a deux minutes ?", "read_text"),
        ("fr_chairs", "Combien de chaises y a-t-il ?", "count"),
    ],
}
EN_VOICES = ["Microsoft David Desktop", "Microsoft Zira Desktop"]
FR_VOICES = [
    ("fr/fr_FR/siwis/medium/fr_FR-siwis-medium", 0),
    ("fr/fr_FR/upmc/medium/fr_FR-upmc-medium", 0),
    ("fr/fr_FR/upmc/medium/fr_FR-upmc-medium", 1),
]


def sapi(text: str, voice: str, path: Path) -> None:
    ps = (
        "Add-Type -AssemblyName System.Speech; $s = New-Object System.Speech.Synthesis.SpeechSynthesizer; "
        f"$s.SelectVoice('{voice}'); $s.SetOutputToWaveFile('{path}'); $s.Speak(\"{text}\"); $s.Dispose()"
    )
    subprocess.run(["powershell.exe", "-NoProfile", "-Command", ps], check=True)


def piper(text: str, voice_path: str, speaker: int, path: Path) -> None:
    from huggingface_hub import hf_hub_download
    from piper import PiperVoice, SynthesisConfig

    onnx = hf_hub_download("rhasspy/piper-voices", voice_path + ".onnx")
    hf_hub_download("rhasspy/piper-voices", voice_path + ".onnx.json")
    v = PiperVoice.load(onnx)
    with wave.open(str(path), "wb") as wf:
        v.synthesize_wav(text, wf, syn_config=SynthesisConfig(speaker_id=speaker))


def add_noise(src: Path, dst: Path, snr_db: float = 10.0, seed: int = 0) -> None:
    with wave.open(str(src), "rb") as r:
        params = r.getparams()
        x = np.frombuffer(r.readframes(r.getnframes()), dtype=np.int16).astype(np.float32)
    p_sig = float(np.mean(x**2)) or 1.0
    noise = np.random.default_rng(seed).normal(0, np.sqrt(p_sig / 10 ** (snr_db / 10)), x.shape)
    y = np.clip(x + noise, -32768, 32767).astype(np.int16)
    with wave.open(str(dst), "wb") as w:
        w.setparams(params)
        w.writeframes(y.tobytes())


def main() -> int:
    OUT.mkdir(parents=True, exist_ok=True)
    manifest = []
    for lang, items in QUESTIONS.items():
        voices = EN_VOICES if lang == "en" else FR_VOICES
        for vi, voice in enumerate(voices):
            for key, text, intent in items:
                p = OUT / f"{key}_v{vi}.wav"
                if not p.exists():
                    if lang == "en":
                        sapi(text, str(voice), p)
                    else:
                        piper(text, voice[0], voice[1], p)  # type: ignore[index]
                pn = OUT / f"{key}_v{vi}_noisy.wav"
                if not pn.exists():
                    add_noise(p, pn, seed=vi)
                for path, cond in ((p, "clean"), (pn, "noise_snr10")):
                    manifest.append(
                        {
                            "file": path.name,
                            "language": lang,
                            "text": text,
                            "intent": intent,
                            "voice": voice if lang == "en" else f"{voice[0].split('/')[-1]}#{voice[1]}",
                            "condition": cond,
                        }
                    )
                print("ok", p.name)
    (OUT / "manifest.json").write_text(json.dumps(manifest, indent=2, ensure_ascii=False), "utf-8")
    print(f"{len(manifest)} fixtures -> {OUT}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
