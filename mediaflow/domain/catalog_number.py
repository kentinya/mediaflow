from __future__ import annotations

import re

_WHOLE_NUMBER = re.compile(r"([A-Za-z]{2,10})[-_]?([0-9]{2,5})", re.ASCII)
_FC2_NUMBER = r"(?:FC2[-_](?:PPV[-_])?|PPV[-_])([0-9]{4,9})"
_WHOLE_FC2 = re.compile(_FC2_NUMBER, re.ASCII | re.IGNORECASE)
_WORK_ANCHOR = re.compile(r"[0-9]{1,12}", re.ASCII)
_FILENAME_NUMBER = re.compile(
    rf"(?<![A-Za-z0-9])(?:{_FC2_NUMBER}|(?<![0-9][-_])[A-Z]{{2,10}}[-_][0-9]{{2,5}})"
    r"(?![A-Za-z0-9])",
    re.ASCII | re.IGNORECASE,
)


def normalize_catalog_number(value: str) -> str | None:
    value = value.strip()
    fc2 = _WHOLE_FC2.fullmatch(value)
    if fc2 and (value[:3].upper() == "FC2" or len(fc2[1]) in (6, 7)):
        return f"FC2-PPV-{fc2[1]}"
    match = _WHOLE_NUMBER.fullmatch(value)
    if match and match[1].upper() == "PPV":
        return None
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
            number
            for match in _FILENAME_NUMBER.finditer(filename)
            if (number := normalize_catalog_number(match[0])) is not None
        )
    )


def catalog_number_prefix(provider_id: str) -> str | None:
    base, separator, anchor = provider_id.partition("~")
    if separator and not _WORK_ANCHOR.fullmatch(anchor):
        return None
    number = normalize_catalog_number(base)
    return number.partition("-")[0] if number else None
