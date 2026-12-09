"""Check repository paths and JSON in the current checkout."""

import json
import os
from pathlib import Path
import re
import subprocess

JSON_STRING = r'"(?:[^"\\]|\\.)*"'
JSONC_COMMENTS = re.compile(JSON_STRING + r"|//[^\r\n]*|/\*[\s\S]*?\*/")
JSONC_TRAILING_COMMAS = re.compile(JSON_STRING + r"|,(?=\s*[}\]])")


def reject_constant(value: str) -> None:
    raise ValueError(f"{value} is not valid JSON")


def strip_trailing_comma(match: re.Match[str]) -> str:
    if match[0] != ",":
        return match[0]
    preceding = match.string[:match.start()].rstrip()
    return " " if preceding and preceding[-1] not in "[{,:" else ","


def read_json(path: Path) -> None:
    source = path.read_text(encoding="utf-8")
    if path.name.startswith("tsconfig.") and path.suffix == ".json":
        # Keep strings and line positions intact when removing JSONC syntax.
        source = JSONC_COMMENTS.sub(
            lambda match: (
                match[0] if match[0].startswith('"') else re.sub(r"[^\r\n]", " ", match[0])
            ),
            source,
        )
        source = JSONC_TRAILING_COMMAS.sub(strip_trailing_comma, source)
    json.loads(source, parse_constant=reject_constant)


def main() -> int:
    tracked = subprocess.check_output(["git", "ls-files", "-z"])
    errors = []
    json_count = 0

    for entry in tracked.split(b"\0"):
        if not entry:
            continue
        path = Path(os.fsdecode(entry))
        parts = {part.lower() for part in path.parts}
        name = path.name.lower()

        if name != ".env.example" and (
            name == ".env" or name.startswith(".env.") or name.endswith(".env")
        ):
            errors.append(f"{str(path)!r}: tracked environment file")
        if parts & {"node_modules", ".venv", "venv", ".virtualenv", "virtualenv"} or (
            name == "pyvenv.cfg"
        ):
            errors.append(f"{str(path)!r}: tracked dependency or virtual environment file")

        if path.suffix.lower() == ".json":
            json_count += 1
            if path.is_symlink():
                errors.append(f"{str(path)!r}: tracked JSON must be a regular file")
                continue
            try:
                read_json(path)
            except (OSError, ValueError) as exc:
                errors.append(f"{str(path)!r}: invalid or unreadable JSON ({exc})")

    if errors:
        print("\n".join(errors))
        return 1
    print(f"Validated {json_count} tracked JSON files and all tracked paths.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
