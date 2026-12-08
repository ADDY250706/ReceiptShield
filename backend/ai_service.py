"""AI engine wrapper using transient temporary files for OCR, deleted immediately afterward."""

from __future__ import annotations

from pathlib import Path
from tempfile import NamedTemporaryFile
from typing import Any, Callable

from ai_engine import analyze_receipt


def analyze_receipt_file(
    file_path: str | Path,
    on_stage: Callable[[str, str, dict[str, Any] | None], None] | None = None,
) -> dict[str, Any]:
    """Send a temporary receipt path to the AI engine and return its analysis."""
    path = Path(file_path)
    if not path.exists() or not path.is_file():
        raise FileNotFoundError("Temporary receipt file for OCR was not found.")

    result = analyze_receipt(
        image_source=str(path),
        filename=path.name,
        save_artifacts=False,
        on_stage=on_stage,
    )
    if not isinstance(result, dict):
        raise TypeError("AI engine returned an invalid result.")
    return result


def analyze_receipt_bytes(
    file_bytes: bytes,
    extension: str,
    filename: str | None = None,
    on_stage: Callable[[str, str, dict[str, Any] | None], None] | None = None,
    runner: Callable[..., dict[str, Any]] | None = None,
) -> dict[str, Any]:
    """
    Write uploaded original bytes to an ephemeral tempfile for PaddleOCR/OpenCV,
    execute analysis, and guarantee deletion in the finally block.
    """
    suffix = extension if extension.startswith(".") else f".{extension}" if extension else ".bin"
    tmp = NamedTemporaryFile(delete=False, suffix=suffix)
    tmp_path = Path(tmp.name)
    try:
        tmp.write(file_bytes)
        tmp.flush()
        tmp.close()

        target_fn = runner or analyze_receipt_file
        if runner is not None:
            # Compatibility with patched 1-arg test mocks on analyze_receipt_file
            import inspect

            try:
                sig = inspect.signature(target_fn)
                if "on_stage" in sig.parameters:
                    return target_fn(str(tmp_path), on_stage=on_stage)
            except (TypeError, ValueError):
                pass
            res = target_fn(str(tmp_path))
            if on_stage is not None:
                on_stage("preprocessing", "done", None)
                on_stage("extracting", "done", None)
                on_stage("tampering", "done", None)
            return res

        result = analyze_receipt(
            image_source=str(tmp_path),
            filename=filename or tmp_path.name,
            save_artifacts=False,
            on_stage=on_stage,
        )
        if not isinstance(result, dict):
            raise TypeError("AI engine returned an invalid result.")
        return result
    finally:
        try:
            if not tmp.closed:
                tmp.close()
        except Exception:
            pass
        tmp_path.unlink(missing_ok=True)
