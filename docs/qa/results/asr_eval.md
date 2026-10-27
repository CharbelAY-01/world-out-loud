# ASR evaluation (faster-whisper, CPU int8)

Clips: 80 synthetic TTS questions (EN: 2 SAPI voices; FR: 3 Piper voices), clean + white noise SNR 10 dB. Language is passed explicitly (as the app does).

| model | lang | condition | n | mean WER | intent acc. (95% CI) | p50 ms | p95 ms |
|---|---|---|---|---|---|---|---|
| base | en | clean | 16 | 0.000 | 16/16 (0.81-1.00) | 430.6 | 527.3 |
| base | en | noise_snr10 | 16 | 0.067 | 16/16 (0.81-1.00) | 423.6 | 691.4 |
| base | fr | clean | 24 | 0.216 | 21/24 (0.69-0.96) | 463.3 | 519.3 |
| base | fr | noise_snr10 | 24 | 0.400 | 20/24 (0.64-0.93) | 530.5 | 1395.6 |
| small | en | clean | 16 | 0.000 | 16/16 (0.81-1.00) | 1369.5 | 2251.1 |
| small | en | noise_snr10 | 16 | 0.016 | 16/16 (0.81-1.00) | 1394.8 | 1764.5 |
| small | fr | clean | 24 | 0.151 | 20/24 (0.64-0.93) | 1334.6 | 2266.9 |
| small | fr | noise_snr10 | 24 | 0.255 | 18/24 (0.55-0.88) | 1339.6 | 1888.3 |

Intent accuracy = the transcript, parsed by the app's EN/FR question parser, yields the expected intent (what matters for answering). Synthetic voices are cleaner than real users; real-user accents/noise must be checked manually (MANUAL TEST REQUIRED).

Worst transcripts:

- `fr_who_v0_noisy.wav`: “Je veux qu'il y ait de vos mots.” (ref “Qui est devant moi ?”, WER 2.25)
- `fr_chairs_v1_noisy.wav`: “C'est combien de choses qu'ils actient ?” (ref “Combien de chaises y a-t-il ?”, WER 1.0)
- `fr_door_v2_noisy.wav`: “Ils étchent une corde.” (ref “Y a-t-il une porte ?”, WER 0.833)
- `fr_front_v1_noisy.wav`: “C'est Astilly, adorons-moi.” (ref “Qu'est-ce qu'il y a devant moi ?”, WER 0.778)
- `en_door_v0_noisy.wav`: “He's near a door.” (ref “Is there a door?”, WER 0.75)
- `fr_chairs_v1.wav`: “combien de chaise et attire.” (ref “Combien de chaises y a-t-il ?”, WER 0.714)
