"""Checks the patch the PoB bump job hands to the write job of patch-watch.yml.

    python tools/check_bump_patch.py <bump.patch> --sha <commit> --tag <tag>

The patch comes from a job that ran third-party code (PoB, LuaJIT build,
install scripts), so the job with write access trusts nothing in it beyond
what a bump may change:

- tools/setup_pob.sh: exactly the pin line, replaced by the line
  `astrolabe-data pob-pin` writes for this commit and tag, nothing else;
- evals/golden/expected/<id>.json: changed content of existing files only.

No new, deleted, renamed or mode-changed files, no binary patches. Exit 0 when
the patch is acceptable, 1 with the reasons otherwise.
"""

from __future__ import annotations

import argparse
import re
import sys
from pathlib import Path

PIN_FILE = "tools/setup_pob.sh"
EXPECTED = re.compile(r"^evals/golden/expected/[A-Za-z0-9_-]+\.json$")
PIN_LINE = re.compile(r'^POB_REF="\$\{POB_REF:-[0-9a-f]{40}\}"')
SHA = re.compile(r"^[0-9a-f]{40}$")
FORBIDDEN_HEADERS = ("new file mode", "deleted file mode", "old mode", "new mode", "rename from",
                     "rename to", "copy from", "copy to", "similarity index", "GIT binary patch",
                     "Binary files")


def pin_line(sha: str, tag: str) -> str:
    """The pin line as `astrolabe-data pob-pin` writes it (see watch.ts `bumpPin`, `pinNote`)."""
    return f'POB_REF="${{POB_REF:-{sha}}}"   # PoB-PoE2 release {tag} = what players run'


def split_files(patch: str) -> list[tuple[str, list[str]]]:
    files: list[tuple[str, list[str]]] = []
    for line in patch.splitlines():
        if line.startswith("diff --git "):
            m = re.match(r"^diff --git a/(\S+) b/(\S+)$", line)
            if not m or m.group(1) != m.group(2):
                files.append((line, ["<unparsable header>"]))
                continue
            files.append((m.group(1), []))
        elif files:
            files[-1][1].append(line)
        elif line.strip():
            files.append(("<text before the first file>", [line]))
    return files


def problems(patch: str, sha: str, tag: str) -> list[str]:
    if not SHA.match(sha):
        return [f"not a commit: {sha}"]
    found: list[str] = []
    files = split_files(patch)
    if not files:
        return ["the patch is empty"]
    pin_changed = False
    for path, body in files:
        for line in body:
            if line.startswith(FORBIDDEN_HEADERS) or line == "<unparsable header>":
                found.append(f"{path}: not allowed in a bump: {line}")
        changes = [l for l in body if (l.startswith("+") or l.startswith("-"))
                   and not l.startswith(("+++ ", "--- "))]
        if path == PIN_FILE:
            pin_changed = True
            removed = [l[1:] for l in changes if l.startswith("-")]
            added = [l[1:] for l in changes if l.startswith("+")]
            if len(removed) != 1 or not PIN_LINE.match(removed[0]):
                found.append(f"{PIN_FILE}: must remove exactly the old pin line, removes {removed!r}")
            if added != [pin_line(sha, tag)]:
                found.append(f"{PIN_FILE}: must add exactly {pin_line(sha, tag)!r}, adds {added!r}")
        elif not EXPECTED.match(path):
            found.append(f"{path}: outside the pin file and the golden expected values")
    if not pin_changed:
        found.append(f"{PIN_FILE}: the pin is not bumped")
    return found


def main(argv: list[str] | None = None) -> int:
    p = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    p.add_argument("patch")
    p.add_argument("--sha", required=True)
    p.add_argument("--tag", required=True)
    args = p.parse_args(argv)
    found = problems(Path(args.patch).read_text(encoding="utf-8"), args.sha, args.tag)
    for f in found:
        print(f"REJECTED {f}", file=sys.stderr)
    return 1 if found else 0


if __name__ == "__main__":
    sys.exit(main())
