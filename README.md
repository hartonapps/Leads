# Maps Lead Finder

Local Google Maps lead finder built with Node.js and Playwright.

## What it does

- Serves a polished browser UI from a local Node server
- Launches your installed Chromium or Chrome executable
- Searches Google Maps for a keyword + location
- Scrapes structured business data
- Exports the final dataset as CSV

## Requirements

- Node.js 18+
- Chromium or Chrome installed locally

If the executable is not detected automatically, set `CHROMIUM_PATH` or `CHROME_PATH`.

## Run

```bash
npm start
```

Then open:

```text
http://localhost:3000
```

## Notes

- The backend runs only on your machine.
- The app serves the frontend and API from the same local server.
- Scraping Google Maps can be sensitive to page layout changes and rate limits, so the scraper uses best-effort selectors and deduplication.
