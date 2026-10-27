# ASR evaluation (faster-whisper, CPU int8)

Clips: 80 synthetic TTS questions (EN: 2 SAPI voices; FR: 3 Piper voices), clean + white noise SNR 10 dB. Language is passed explicitly (as the app does).

| model | lang | condition | n | mean WER | intent acc. (95% CI) | p50 ms | p95 ms |
|---|---|---|---|---|---|---|---|
| base | en | clean | 16 | 0.000 | 16/16 (0.81-1.00) | 414.8 | 473.0 |
| base | en | noise_snr10 | 16 | 0.067 | 16/16 (0.81-1.00) | 412.1 | 478.5 |
| base | fr | clean | 24 | 0.205 | 21/24 (0.69-0.96) | 412.1 | 439.4 |
| base | fr | noise_snr10 | 24 | 0.362 | 18/24 (0.55-0.88) | 423.1 | 1126.2 |
| small | en | clean | 16 | 0.000 | 16/16 (0.81-1.00) | 1204.0 | 1317.4 |
| small | en | noise_snr10 | 16 | 0.016 | 16/16 (0.81-1.00) | 1199.8 | 1245.1 |
| small | fr | clean | 24 | 0.132 | 22/24 (0.74-0.98) | 1237.3 | 1444.2 |
| small | fr | noise_snr10 | 24 | 0.246 | 21/24 (0.69-0.96) | 1255.5 | 1429.7 |

Intent accuracy = the transcript, parsed by the app's EN/FR question parser, yields the expected intent (what matters for answering). Synthetic voices are cleaner than real users; real-user accents/noise must be checked manually (MANUAL TEST REQUIRED).

Worst transcripts:

- `fr_who_v0_noisy.wav`: “Il y a de moi moi.” (ref “Qui est devant moi ?”, WER 1.25)
- `fr_chairs_v1_noisy.wav`: “C'est combien de choses qu'il active ?” (ref “Combien de chaises y a-t-il ?”, WER 1.0)
- `fr_chairs_v2_noisy.wav`: “convient de chez les patis.” (ref “Combien de chaises y a-t-il ?”, WER 0.857)
- `fr_door_v2_noisy.wav`: “Ils étchent une corde.” (ref “Y a-t-il une porte ?”, WER 0.833)
- `en_door_v0_noisy.wav`: “He's near a door.” (ref “Is there a door?”, WER 0.75)
- `fr_chairs_v1.wav`: “combien de chaise et attire.” (ref “Combien de chaises y a-t-il ?”, WER 0.714)
