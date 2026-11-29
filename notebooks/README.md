# Notebooks — interactive experiments, batch inference and evaluation (Path B)

These notebooks are for **experiments, batch inference, evaluation and benchmarks only**. The live app
(phone PWA + dashboard + FastAPI server) runs on the laptop (Path A) and never depends on them.
They never start the app, an API server or a tunnel, never create a public URL, and contain no keep-alive
code. Every notebook also runs on a CPU-only runtime: GPU-only steps are guarded with
`torch.cuda.is_available()` and print what was skipped.

Use only the repository's **synthetic fixtures** or data recorded with the informed consent of everyone in
it. Nothing here recognises faces or identities, and nothing here is a safety or navigation system.

## Order of execution

| # | notebook | what it does | CPU | GPU |
|---|---|---|---|---|
| 00 | `00_environment_check.ipynb` | Colab vs local, CPU/GPU/VRAM, RAM, disk, Python; gets the repo + deps; `OUT_DIR` | yes | — |
| 01 | `01_model_download_and_smoke_tests.ipynb` | `scripts/download_models.py`; smoke test of every real adapter → `smoke.json` | yes | large VLM download only with GPU |
| 02 | `02_ocr_object_detection_benchmark.ipynb` | `eval_vision` (OCR CER/WER × 7 degradations, door detection, latency) CPU, then a GPU variant | yes (slow) | GPU variant |
| 03 | `03_embeddings_semantic_search.ipynb` | `eval_memory` (Recall@1/3/5, MRR, answers) + score-fusion ablation + embedding-space check | yes | not needed |
| 04 | `04_vlm_grounded_qa_experiments.ipynb` | SmolVLM-256M / SmolVLM2-2.2B / Qwen3-VL-2B with the real grounded prompt + verifier vs evidence-only | 256M only | 2B models |
| 05 | `05_speech_multilingual_experiments.ipynb` | EN/FR spoken-question fixtures; faster-whisper tiny/base/small WER, intent accuracy, latency | int8 | float16 |
| 06 | `06_evaluation_and_export.ipynb` | runs what is cheap and missing, `summary.json` + `REPORT.md`, zip for download | yes | — |

Every notebook starts with the **same setup cell**. It is
idempotent: it finds the repository (or clones it / extracts an uploaded zip on Colab), installs missing
backend dependencies on Colab only, sets `HF_HUB_DISABLE_SYMLINKS_WARNING`, puts `backend/`, `scripts/` and
`datasets/synthetic_fixtures/` on `sys.path`, and picks `OUT_DIR`:

* local: `notebooks/outputs_local/` (gitignored)
* Colab: `notebooks/outputs/` on the VM (gitignored), or `MyDrive/world-out-loud/outputs` when
  `USE_DRIVE = True` (Drive is mounted only after Google's consent dialog; default `False`)

Results are **never** written into `docs/qa/results/` by a notebook: the setup cell replaces
`scripts/evaluate.py`'s `save()` with one that writes to `OUT_DIR`.

## Running on Google Colab (free tier)

1. Open a notebook in Colab (File → Open notebook → GitHub, authorise access to the private repo, or upload
   the `.ipynb`). For GPU notebooks choose Runtime → Change runtime type → GPU (a request; the free tier does
   not guarantee one).
2. Give the setup cell access to the repository — each Colab notebook runs on its **own VM**, so this
   happens in every notebook (it is skipped when already done):
   * private repo: add a fine-grained GitHub token with read-only *Contents* access to this repo as the Colab
     secret `GITHUB_TOKEN` (key icon, enable notebook access) and set `REPO_URL`. The token is read with
     `google.colab.userdata.get`, never printed, and removed from `.git/config` after cloning;
   * or upload a zip of the repository (without `.venv`, `node_modules`, `data/`) to `/content`.
3. Dependencies: the setup cell reads the pins from `backend/pyproject.toml` **at run time** (base + `ml`
   extra), so it always matches the repository. By default (`PIN_TORCH = False`) it keeps Colab's
   preinstalled `torch`/`torchvision`, which are built for the VM's CUDA driver (a different torch wheel can
   lose GPU support); set `PIN_TORCH = True` to install the repo's exact torch pins. The versions actually
   used are recorded in `environment.json` and in every result's `hardware` block. The backend package is
   registered with `pip install --no-deps -e backend` (`--ignore-requires-python`, because the backend
   declares `<3.13`); imports also work via `sys.path`. If pip changes numpy (the repo pins it), the cell
   tells you to use Runtime → Restart session and re-run.
4. Set `USE_DRIVE = True` if you want outputs of 00–05 to accumulate in one Drive folder so that 06 can
   summarise them all; otherwise 06 runs the cheap evaluations itself on its own VM.

Colab free-tier caveats: GPU type/availability is not guaranteed and can change; sessions have idle and
maximum-lifetime limits and VMs are wiped afterwards (download or use Drive); usage quotas apply. Colab is
not used to host the app, an API or a tunnel, and no notebook tries to keep a session alive.

## Running locally (Windows, CPU)

The backend venv (`backend/.venv`) has the pinned ML stack but no Jupyter, and must not be modified. A
small helper venv provides Jupyter + matplotlib and *appends* the backend venv's site-packages via a
`.pth` file, so the kernel sees exactly the backend's pinned packages (the packages present in both are
identical versions):

```powershell
$base = "$env:APPDATA\uv\python\cpython-3.11-windows-x86_64-none\python.exe"   # same 3.11 as backend\.venv
& $base -m venv notebooks\.venv-nb
notebooks\.venv-nb\Scripts\python -m pip install nbclient nbformat ipykernel
notebooks\.venv-nb\Scripts\python -m pip install --no-deps matplotlib contourpy cycler fonttools kiwisolver python-dateutil six
(Resolve-Path backend\.venv\Lib\site-packages).Path | Out-File -Encoding ascii notebooks\.venv-nb\Lib\site-packages\zz_backend_venv.pth
$env:HF_HUB_OFFLINE = "1"          # models already cached by scripts\download_models.py
notebooks\.venv-nb\Scripts\python notebooks\tools\run_local.py 00 01 03 04
```

`run_local.py` executes notebooks headlessly with `nbclient` and writes executed copies to
`notebooks/outputs_local/executed/` plus `run_log.json`. You can also open them interactively with any
Jupyter front-end using that interpreter as the kernel. The notebooks in Git are kept **without outputs**.

## Measured runtimes (this laptop, CPU)

Intel Core (Family 6 Model 189), 8 logical CPUs, 31.5 GB RAM, no GPU, Windows 11, Python 3.11.16, torch
2.14.1+cpu, transformers 5.21.0, `HF_HUB_OFFLINE=1` (models already cached), executed with
`tools/run_local.py` on 2026-10-27:

| notebook | wall time | notes |
|---|---|---|
| 00 | 9.6 s | |
| 01 | 22.8 s | cache check 4–5 s; all 5 adapters OK (OCR ≈2.9 s/image, detection ≈1.0 s, Whisper base ≈1.1 s) |
| 02 | not run locally | an earlier CPU run of the same `eval_vision` took several minutes (OCR p50 ≈2.6 s × 85 calls) |
| 03 | 144.7 s | `eval_memory` + ingestion + 12 ablation configurations |
| 04 | 223.4 s | SmolVLM-256M on CPU, 15 generations, p50 8.7 s / p95 17.6 s each; 2B models skipped (no GPU) |
| 05 | not run locally | repo baseline on CPU: base ≈0.43 s/clip, small ≈1.4 s/clip (80 clips) |
| 06 | 42.6 s | memory result re-used; ran `eval_asr(["base"])` on the repo fixtures |

Colab runtimes depend on the VM given and are not measured here.

## Syncing results back (manual)

Notebook 06 zips `OUT_DIR` (JSON/CSV/MD/PNG only — no audio, no executed notebooks) and, on Colab, offers
it for download. Unzip it into a dated folder such as `docs/qa/results/colab/2026-10-27_T4/`, read
`REPORT.md` (it names the hardware), review raw VLM outputs by hand, then cite numbers in
`docs/qa/METRICS.md`. Nothing is uploaded anywhere automatically; never commit audio, real images, tokens
or Drive paths.

## Models and licences

| model | licence | used in |
|---|---|---|
| `PekingU/rtdetr_r18vd_coco_o365` (RT-DETR R18) | Apache-2.0 | 01, 02, 03, 04 |
| `google/owlvit-base-patch32` (OWL-ViT) | Apache-2.0 | 01, 02, 03, 04 |
| EasyOCR 1.7.2 en+fr | Apache-2.0 | 01, 02, 03, 04 |
| `sentence-transformers/paraphrase-multilingual-MiniLM-L12-v2` | Apache-2.0 | 01, 03 |
| `sentence-transformers/clip-ViT-B-32` | MIT | 01, 03 |
| `sentence-transformers/clip-ViT-B-32-multilingual-v1` | Apache-2.0 | 01, 03 |
| `Systran/faster-whisper-{tiny,base,small}` | MIT | 01, 05 |
| `HuggingFaceTB/SmolVLM-256M-Instruct` | Apache-2.0 | 04 |
| `HuggingFaceTB/SmolVLM2-2.2B-Instruct` | Apache-2.0 | 04 (GPU) |
| `Qwen/Qwen3-VL-2B-Instruct` | Apache-2.0 | 04 (GPU) |
| Piper TTS engine (`piper-tts`) | MIT | 01, 05 (fixture synthesis) |
| Piper voices `fr_FR-siwis-medium` / `fr_FR-upmc-medium` | CC-BY 4.0 / CC-BY-SA 4.0 | 05 |
| Piper voices `en_US-lessac-medium` / `en_US-amy-medium` (Colab EN substitute for Windows SAPI) | Blizzard 2013 Lessac licence (non-commercial research) / see mimic3-voices | 05 |

All weights are fetched free from the public Hugging Face Hub; no token, no billing, nothing uploaded.
Generated speech fixtures stay local/gitignored.
