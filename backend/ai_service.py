
from pathlib import Path
from typing import Any, Callable

from ai_engine import analyze_receipt


def analyze_receipt_file(
    file_path: str | Path,
    on_stage: Callable[[str, str, dict[str, Any] | None], None] | None = None,
) -> dict[str, Any]:
    """
    Send a stored receipt to the AI engine and return its analysis.
    """

    path = Path(file_path)

    if not path.exists() or not path.is_file():
        raise FileNotFoundError("Stored receipt file was not found.")

    result = analyze_receipt(
        image_source=str(path),
        filename=path.name,
        save_artifacts=False,
        on_stage=on_stage,
    )

    if not isinstance(result, dict):
        raise TypeError("AI engine returned an invalid result.")

    return result
