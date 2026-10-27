"""World Out Loud backend package."""

import os
import sys

if sys.platform == "win32":
    # faiss-cpu (LLVM libomp) and torch (Intel libiomp5md) both ship an OpenMP runtime on Windows.
    # We allow both to load and keep FAISS single-threaded so only torch runs parallel regions.
    # Verified by tests/test_vector_store.py::test_faiss_matches_numpy_after_torch (see docs/ADR.md ADR-007).
    os.environ.setdefault("KMP_DUPLICATE_LIB_OK", "TRUE")
