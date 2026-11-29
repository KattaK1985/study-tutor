# Study Tutor

Study Tutor is a self-hosted study website and a Codex skill for working from your own course materials, with a dentistry study profile.

- Import lectures and attachments from OneNote into a private Google Drive library.
- Search inside PDFs and Word files, with browser OCR for scanned pages.
- Practise Viva, build class quizzes, import past exams, and resume unfinished quizzes.
- Review by topic and create visual spotters from lecture PDFs.
- Use the standalone skill to study course material directly in Codex.

## Run the sample website

Install Node.js 24 or newer, then run from the project directory:

```sh
npm ci --prefix website
node website/scripts/dev.mjs
```

Open [http://127.0.0.1:8787](http://127.0.0.1:8787/). The sample uses fictional data and needs no cloud credentials.

Run `npm test --prefix website` for the automated tests. GitHub Actions also opens the sample in Chrome, checks the downloadable ZIP, and runs CodeQL on the source.

## Set up your own copy

- [Private deployment and local setup](website/README.md)
- [Using the website and packaging a starter](study-tutor/references/website.md)
- [Study Tutor skill](study-tutor/SKILL.md)
- [Skill evaluation scenarios](study-tutor/evals/pilot.md)

Each hosted copy uses its own Cloudflare, Microsoft, and Google settings. Start with `website/wrangler.example.jsonc` and keep working credentials in the hosting platform's secret store.

To download the source from GitHub, use **Code → Download ZIP**. To build a portable starter ZIP from a checkout, run `python study-tutor/scripts/package_starter.py`.
