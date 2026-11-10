# Vision model on the laptop's GPU (Intel Arc, llama.cpp Vulkan) — free, local, optional

The vision-language model (VLM) can run on the laptop's **integrated Intel Arc 140V GPU** through the official
**llama.cpp** Windows *Vulkan* build. That is about **3× faster than the CPU** and allows a **2× larger model**
(Qwen3-VL **4B** instead of 2B). Everything stays on the laptop: `llama-server` listens on `127.0.0.1` only; no
account, no API key, no cost. Without it the backend falls back to the CPU model (`WOL_VLM_BACKEND=qwen3vl`) or to
detections-only answers.

Installed 2026-11-10 with the user's explicit permission (downloading and running an external program).

## What was installed (official sources, checksums verified)
| item | source | file | SHA-256 |
|---|---|---|---|
| llama.cpp b12244 (2026-11-10), Windows Vulkan x64 | github.com/ggml-org/llama.cpp/releases/tag/b12244 | `llama-b12244-bin-win-vulkan-x64.zip` (36 MB) | `501d17fc5d29e69bf16b473c8bf714a8bbee32f52e634a531128313a9d135853` (= GitHub's published digest) |
| Qwen3-VL-4B-Instruct, Q4_K_M (Apache-2.0) | huggingface.co/Qwen/Qwen3-VL-4B-Instruct-GGUF | `Qwen3VL-4B-Instruct-Q4_K_M.gguf` (2.5 GB) | `66358cb18bb6b3b1b6675aa412c7a88ef01d228f481184d13668e5201c730a0a` |
| vision projector for 4B | same repo | `mmproj-Qwen3VL-4B-Instruct-Q8_0.gguf` (0.45 GB) | `30ba2c7dd3127a4561b6cba9d13d0f711c91bdb38742e2f56d73c8cb596bd06d` |
| Qwen3-VL-8B-Instruct, Q4_K_M (Apache-2.0) | huggingface.co/Qwen/Qwen3-VL-8B-Instruct-GGUF | `Qwen3VL-8B-Instruct-Q4_K_M.gguf` (5.0 GB) | `67d1659bfe71b89d50b45a4ad1a9e5b997e5bb16ce5da66a6a6167abd569e9e2` |
| vision projector for 8B | same repo | `mmproj-Qwen3VL-8B-Instruct-Q8_0.gguf` (0.75 GB) | `c6ba85508d82f42590e6eb77d5340369ab6fecf107a7561d809523d8aa5f3bfd` |

Model checksums were compared with the `lfs.sha256` that Hugging Face publishes for each file. Locations (outside
the repository): `%USERPROFILE%\dev\llama\b12244\bin\` and `%USERPROFILE%\dev\llama\models\`.

## Install on another laptop
```powershell
# 1. llama.cpp: download the latest "llama-bNNNN-bin-win-vulkan-x64.zip" from
#    https://github.com/ggml-org/llama.cpp/releases, compare its SHA-256 with the digest shown on GitHub, unzip into
#    %USERPROFILE%\dev\llama\bNNNN\bin, then check that the GPU is seen:
& "$env:USERPROFILE\dev\llama\bNNNN\bin\llama-server.exe" --list-devices     # -> Vulkan0: Intel(R) Arc(TM) ...
# 2. models: from https://huggingface.co/Qwen/Qwen3-VL-4B-Instruct-GGUF download Qwen3VL-4B-Instruct-Q4_K_M.gguf and
#    mmproj-Qwen3VL-4B-Instruct-Q8_0.gguf into %USERPROFILE%\dev\llama\models (compare SHA-256 with the file page)
```

## Run
```powershell
powershell -ExecutionPolicy Bypass -File scripts\windows\start-vlm-gpu.ps1            # 8B (default), http://127.0.0.1:8090
powershell -ExecutionPolicy Bypass -File scripts\windows\start-vlm-gpu.ps1 -Model 4B  # 4B: about 1 s faster
# in .env (not committed):
#   WOL_VLM_BACKEND=llamacpp
#   WOL_VLM_MODEL=Qwen/Qwen3-VL-8B-Instruct-GGUF:Q4_K_M      (label shown in answers / dashboard)
#   WOL_VLM_LLAMACPP_URL=http://127.0.0.1:8090
powershell -ExecutionPolicy Bypass -File scripts\windows\start-secure.ps1 -SkipBuild
```
The backend reconnects by itself (every 15 s) if the GPU server starts after it or is restarted.

## Measured (this laptop, 2026-11-10; synthetic scenes)
| setup | walking answer | notes |
|---|---|---|
| Qwen3-VL-2B, CPU (transformers bf16) | 6.4–9.6 s | background analysis paused during the question |
| **Qwen3-VL-4B Q4_K_M, Arc GPU (llama.cpp Vulkan)** | **2.4–2.7 s EN, 3.7 s FR** | image ~0.6–0.8 s, generation 23–30 tokens/s; FR adds a short text-only translation call |
| **Qwen3-VL-8B Q4_K_M, Arc GPU (default)** | **2.6–3.0 s EN, 3.7 s FR** | image ~1.1–2.0 s, generation 15–17 tokens/s; terser and says "cannot tell" more often on the synthetic scenes |

## How the answers are made safe
The VLM is only asked for *facts* in five lines (Ahead / Left / Right / Way / Door). Its text is sanitised before it
can be spoken: colours and quoted sign text are removed (not verifiable here; "what does the sign say?" reads signs
with OCR), anything containing safe / clear / "you can walk" is dropped, template echoes are dropped, and English
text is never spoken by the French voice. The app composes the final sentence and never claims that a path is safe
(see `docs/architecture/DECISIONS.md` D-12 and `backend/app/services/navigation.py`).
