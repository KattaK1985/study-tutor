"""Build a portable Study Tutor starter from the project workspace."""

import argparse
from pathlib import Path
from zipfile import ZIP_DEFLATED, ZipFile


FILES = (
    "README.md",
    ".gitignore",
    ".github/workflows/website-checks.yml",
    "study-tutor/SKILL.md",
    "study-tutor/evals/pilot.md",
    "study-tutor/references/dentistry.md",
    "study-tutor/references/onenote.md",
    "study-tutor/references/website.md",
    "study-tutor/scripts/package_starter.py",
    "website/.gitignore",
    "website/README.md",
    "website/package.json",
    "website/package-lock.json",
    "website/schema.sql",
    "website/wrangler.example.jsonc",
    "website/public/index.html",
    "website/public/style.css",
    "website/public/study-icon.png",
    "website/public/study-icon.svg",
    "website/public/study-logo.svg",
    "website/public/apple-touch-icon.png",
    "website/public/manifest.webmanifest",
    "website/public/study-home-192.png",
    "website/public/study-home-512.png",
    "website/public/app.js",
    "website/public/docx-reader.js",
    "website/public/class-search.js",
    "website/public/study-tools.js",
    "website/public/guided-revision.js",
    "website/public/visual-spotters.js",
    "website/public/ocr-reader.js",
    "website/public/past-exams.js",
    "website/public/study-progress.js",
    "website/public/auth/passkey.js",
    "website/public/auth/phone.js",
    "website/public/auth/arcade.js",
    "website/public/auth/appearance.js",
    "website/public/auth/Bungee-Regular.ttf",
    "website/public/auth/Bungee-OFL.txt",
    "website/scripts/check.mjs",
    "website/scripts/check-local.mjs",
    "website/scripts/check-study-progress.mjs",
    "website/scripts/check-class-search.mjs",
    "website/scripts/check-past-exams.mjs",
    "website/scripts/check-guided-revision.mjs",
    "website/scripts/check-visual-spotters.mjs",
    "website/scripts/chatgpt-auth.mjs",
    "website/scripts/dev.mjs",
    "website/scripts/build-ocr.mjs",
    "website/scripts/local-study.mjs",
    "website/src/oauth.mjs",
    "website/src/passkey.mjs",
    "website/src/phone-login.mjs",
    "website/src/reviews.mjs",
    "website/src/sources.mjs",
    "website/src/study-progress.mjs",
    "website/src/guided-revision.mjs",
    "website/src/visual-spotters.mjs",
    "website/src/worker.mjs",
)

START_HERE = """# Study Tutor Starter

Open [the setup guide](study-tutor/references/website.md) to run the sample or
create a private website with your own accounts. The [Study Tutor skill](study-tutor/SKILL.md)
can also tutor you directly from course material in Codex.
"""


def main():
    root = Path(__file__).resolve().parents[2]
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--output", type=Path, default=root / "Study-Tutor-Starter.zip")
    args = parser.parse_args()
    output = args.output.resolve()
    if output.suffix.lower() != ".zip":
        parser.error("--output must be a ZIP filename")
    contents = {name: (root / name).read_bytes() for name in FILES}
    with ZipFile(output, "w", compression=ZIP_DEFLATED) as archive:
        archive.writestr("Study-Tutor-Starter/START-HERE.md", START_HERE)
        for name, content in contents.items():
            archive.writestr(f"Study-Tutor-Starter/{name}", content)
    with ZipFile(output) as archive:
        failed = archive.testzip()
        if failed:
            raise OSError(f"Failed to verify {failed} in {output}")
    print(output)


if __name__ == "__main__":
    main()
