"""Build the OpenAI directory update from a dashboard export and released skills."""

import argparse
import json
import subprocess
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile, ZipInfo

ROOT = Path(__file__).resolve().parents[1]
SOURCE = "v0.48.0"
PREVIOUS = "1.0.18"
VERSION = "1.0.19"
NOTES = (
    f"GitHits {VERSION} updates all four skills and their references. "
    "Code and documentation searches reuse relevant sources. Dependency reviews "
    "check retained and bundled components and distinguish advisory findings "
    "from application exposure. Setup now links to the onboarding skill, which "
    "uses ChatGPT connection controls for hosted sign-in and asks for explicit "
    "approval before changing local tools."
)
MANIFEST = ".codex-plugin/plugin.json"
ICON = "assets/githits-icon.png"
MCP = ".mcp.json"
ONBOARDING = "skills/githits-onboarding/SKILL.md"
# Public DCR metadata from the hosted server's OAuth discovery document.
OAUTH = "https://miehezlqamnzvrijcaff.supabase.co/auth/v1/oauth"


def released(path: str) -> bytes:
    return subprocess.check_output(["git", "show", f"{SOURCE}:{path}"], cwd=ROOT)


def encode(value: dict) -> bytes:
    return (json.dumps(value, ensure_ascii=False, indent=2) + "\n").encode()


def released_skills() -> dict[str, bytes]:
    paths = subprocess.check_output(
        ["git", "ls-tree", "-r", "--name-only", SOURCE, "--", "skills"],
        cwd=ROOT,
        text=True,
    ).splitlines()
    files = {path: released(path) for path in paths}
    if ONBOARDING not in files:
        raise ValueError("Release lacks the onboarding skill")
    return files


def package(previous: Path, output: Path) -> None:
    canonical = json.loads(released(MANIFEST))
    mcp = json.loads(released(MCP))
    files = released_skills()
    with ZipFile(previous) as archive:
        # A portal upload replaces the entire previous release. Never silently
        # lose a component or pass through an unexpected file from the export.
        if sorted(archive.namelist()) != sorted([MANIFEST, MCP, ICON, *files]):
            raise ValueError("Review changes to the directory package file set")
        plugin = json.loads(archive.read(MANIFEST))
        if plugin["version"] != PREVIOUS or plugin["author"] != canonical["author"]:
            raise ValueError(f"Expected the GitHits {PREVIOUS} dashboard export")
        settings = plugin["extensions"]["com.openai"]
        review = settings["review"]
        cases = review["test_cases"]
        if (len(cases["positive"]), len(cases["negative"])) != (5, 3):
            raise ValueError("Expected five positive and three negative review cases")
        if not review["demo_recording_url"].startswith("https://"):
            raise ValueError("Expected a reviewer-accessible demo URL")
        for field in ("logo", "composerIcon"):
            if plugin["interface"][field] != f"./{ICON}":
                raise ValueError(f"Unexpected {field} in the directory listing")
        if json.loads(archive.read(MCP)) != mcp:
            raise ValueError("Review the existing MCP connection before updating")
        icon = archive.read(ICON)

    # Keep the directory identity, listing and reviewer materials outside Git.
    for field in ("homepage", "repository", "license", "keywords", "skills", "mcpServers"):
        plugin[field] = canonical[field]
    plugin["version"] = VERSION
    settings["onboardingSkill"] = f"./{ONBOARDING}"
    settings.setdefault("publication", {})["release_notes"] = NOTES

    server = mcp["mcpServers"]["githits"]
    server["extensions"] = {
        "com.openai": {
            "auth": {
                "type": "oauth",
                "authorizationUrl": f"{OAUTH}/authorize",
                "tokenUrl": f"{OAUTH}/token",
                "registrationUrl": f"{OAUTH}/clients/register",
                "client": {"mode": "dcr"},
            }
        }
    }

    files.update({MANIFEST: encode(plugin), MCP: encode(mcp), ICON: icon})
    with ZipFile(output, "x") as archive:
        for path, data in sorted(files.items()):
            entry = ZipInfo(path)
            entry.create_system = 3
            entry.external_attr = 0o100644 << 16
            archive.writestr(entry, data, compress_type=ZIP_DEFLATED)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("previous", type=Path)
    parser.add_argument("output", type=Path)
    args = parser.parse_args()
    package(args.previous, args.output)
