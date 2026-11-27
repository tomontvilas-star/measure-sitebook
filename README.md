# Measure — Site book

Buildless iPad web app for dictating door/window survey measurements.

Files: `index.html`, `logic.js`, `app.js` — upload all three to any static host (HTTPS required for the microphone).

- Voice in: Safari's built-in speech recognition (free, Apple dictation; needs signal).
- Voice out: the iPad's built-in voices (free, offline).
- Data: kept in the browser on the device (localStorage). Use Download backup after each job.

Tests: `node --test tests/logic.test.mjs` and `python3 tests/ui_test.py` (Playwright).
