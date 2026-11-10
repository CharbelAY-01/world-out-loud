<#
.SYNOPSIS
  Start the local GPU vision model for World Out Loud: llama.cpp (Vulkan build) serving Qwen3-VL on the laptop's
  integrated GPU (Intel Arc), OpenAI-compatible API on 127.0.0.1 only (images never leave the laptop).
.DESCRIPTION
  One-time setup (free, open source, verified checksums) is described in docs/setup/GPU_VLM_SETUP.md:
    * llama.cpp Windows Vulkan release  -> %USERPROFILE%\dev\llama\<build>\bin\llama-server.exe
    * Qwen/Qwen3-VL-4B-Instruct-GGUF and/or Qwen/Qwen3-VL-8B-Instruct-GGUF (Apache-2.0) -> %USERPROFILE%\dev\llama\models
  Then set in .env:  WOL_VLM_BACKEND=llamacpp  WOL_VLM_MODEL=Qwen/Qwen3-VL-8B-Instruct-GGUF:Q4_K_M
  and start the backend as usual (start-secure.ps1). The backend reconnects by itself if this server starts later.
.EXAMPLE
  powershell -ExecutionPolicy Bypass -File scripts\windows\start-vlm-gpu.ps1            # 8B (default: strongest)
  powershell -ExecutionPolicy Bypass -File scripts\windows\start-vlm-gpu.ps1 -Model 4B  # 4B (about 1 s faster)
#>
param(
  [ValidateSet("4B", "8B")][string]$Model = "8B",
  [int]$Port = 8090,
  [string]$LlamaDir = "",
  [string]$ModelDir = "$env:USERPROFILE\dev\llama\models",
  [int]$Context = 4096
)
$ErrorActionPreference = "Stop"
if (-not $LlamaDir) {
  $found = Get-ChildItem "$env:USERPROFILE\dev\llama" -Recurse -Filter "llama-server.exe" -ErrorAction SilentlyContinue |
    Sort-Object LastWriteTime -Descending | Select-Object -First 1
  if (-not $found) { throw "llama-server.exe not found under $env:USERPROFILE\dev\llama - see docs/setup/GPU_VLM_SETUP.md" }
  $LlamaDir = $found.DirectoryName
}
$files = @{
  "4B" = @("Qwen3VL-4B-Instruct-Q4_K_M.gguf", "mmproj-Qwen3VL-4B-Instruct-Q8_0.gguf")
  "8B" = @("Qwen3VL-8B-Instruct-Q4_K_M.gguf", "mmproj-Qwen3VL-8B-Instruct-Q8_0.gguf")
}
$weights = Join-Path $ModelDir $files[$Model][0]
$mmproj = Join-Path $ModelDir $files[$Model][1]
foreach ($f in @($weights, $mmproj)) { if (-not (Test-Path $f)) { throw "Missing model file: $f" } }

$busy = Get-NetTCPConnection -State Listen -LocalPort $Port -ErrorAction SilentlyContinue
if ($busy) { throw "Port $Port is already in use (PID $($busy[0].OwningProcess))." }

Write-Host "Starting Qwen3-VL $Model on the GPU (llama.cpp Vulkan) at http://127.0.0.1:$Port ..."
& "$LlamaDir\llama-server.exe" -m $weights --mmproj $mmproj --host 127.0.0.1 --port $Port -ngl 99 -c $Context `
  --parallel 1
