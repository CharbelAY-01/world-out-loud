"""Execute notebooks headlessly on the local machine (no Colab) and keep executed copies + a run log.

    notebooks\\.venv-nb\\Scripts\\python notebooks\\tools\\run_local.py 00 01 03

The kernel is the interpreter running this script. `.venv-nb` holds only Jupyter + matplotlib and a .pth file
that appends backend/.venv site-packages, so the kernel sees exactly the backend's pinned ML stack
(see notebooks/README.md). Executed notebooks go to notebooks/outputs_local/executed/ (gitignored).
"""

from __future__ import annotations

import json
import sys
import time
from datetime import UTC, datetime
from pathlib import Path

import nbformat
from nbclient import NotebookClient
from nbclient.exceptions import CellExecutionError

NB_DIR = Path(__file__).resolve().parents[1]
OUT = NB_DIR / "outputs_local"


def main(argv: list[str]) -> int:
    prefixes = argv or ["00", "01", "03"]
    (OUT / "executed").mkdir(parents=True, exist_ok=True)
    log_path = OUT / "run_log.json"
    log = json.loads(log_path.read_text("utf-8")) if log_path.exists() else []
    failures = 0
    for pre in prefixes:
        path = next(NB_DIR.glob(f"{pre}_*.ipynb"))
        nb = nbformat.read(path, as_version=4)
        client = NotebookClient(nb, timeout=7200, kernel_name="python3",
                                resources={"metadata": {"path": str(NB_DIR)}})
        t0 = time.perf_counter()
        status, error = "PASS", None
        try:
            client.execute()
        except CellExecutionError as exc:
            status, error = "FAIL", str(exc)[-2000:]
            failures += 1
        secs = round(time.perf_counter() - t0, 1)
        nbformat.write(nb, OUT / "executed" / path.name)
        log.append({"notebook": path.name, "status": status, "seconds": secs, "error": error,
                    "python": sys.executable, "finished_at": datetime.now(UTC).isoformat()})
        log_path.write_text(json.dumps(log, indent=2), "utf-8")
        print(f"{status} {path.name} in {secs} s" + (f"\n{error}" if error else ""), flush=True)
    return 1 if failures else 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
