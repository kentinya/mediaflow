from __future__ import annotations

import re

_WHOLE_NUMBER = re.compile(r"([A-Za-z]{2,10})[-_]?([0-9]{2,5})", re.ASCII)
_FILENAME_NUMBER = re.compile(
    r"(?<![A-Za-z0-9])(?<![0-9][-_])([A-Za-z]{2,10})[-_]([0-9]{2,5})(?![A-Za-z0-9])", re.ASCII
)


def normalize_catalog_number(value: str) -> str | None:
    match = _WHOLE_NUMBER.fullmatch(value.strip())
    return f"{match[1].upper()}-{match[2]}" if match else None


def filename_catalog_numbers(filename: str, extension: str) -> tuple[str, ...]:
    suffix = "." + extension.lstrip(".")
    if extension and filename.lower().endswith(suffix.lower()):
        filename = filename[: -len(suffix)]
    number = normalize_catalog_number(filename)
    if number is not None:
        return (number,)
    return tuple(
        dict.fromkeys(
            f"{match[1].upper()}-{match[2]}" for match in _FILENAME_NUMBER.finditer(filename)
        )
    )
