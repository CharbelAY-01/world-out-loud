# Licence decision note (no LICENSE file chosen yet)

A repository licence has **not** been selected, deliberately: the code is coursework at Université Antonine and
ownership/publication rules for student projects must be confirmed with the course instructor first. Until then
the repository should stay **private** and is "all rights reserved" by its authors.

Findings to support the decision:
* Python dependencies (`docs/qa/results/python_licenses.md`): MIT / BSD / Apache-2.0 / PSF, except
  `num2words` and `python-bidi` (LGPL, used unmodified as libraries — compatible with any choice below).
* Frontend dependencies: MIT / ISC / Apache-2.0 (React, Vite, Tailwind, TanStack Query, Radix, hls.js, lucide,
  qrcode, Playwright, axe-core MPL-2.0 as a dev tool).
* ffmpeg via `imageio-ffmpeg` is a **GPL** build executed as a separate process (not linked); redistributing the
  binary would carry GPL obligations — we do not commit or redistribute it (it is downloaded by pip).
* Model weights are downloaded at setup, never committed: Apache-2.0 (RT-DETR, OWL-ViT, MiniLM, SmolVLM, Qwen3-VL,
  CLIP multilingual), MIT (OpenAI CLIP, Whisper/faster-whisper weights). EasyOCR models Apache-2.0.
* Test voices: Piper `fr_FR-siwis` (CC-BY-4.0, attribution: SIWIS database, University of Edinburgh),
  `fr_FR-upmc` (CC-BY-SA-4.0); generated audio is not committed.

Recommendation once allowed: **MIT** (or Apache-2.0 if an explicit patent grant is wanted). Add the chosen
`LICENSE` file, update this note and the README badge.
