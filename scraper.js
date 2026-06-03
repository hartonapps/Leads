const { chromium } = require("playwright");

const CANDIDATE_EXECUTABLES = [
  process.env.CHROMIUM_PATH,
  process.env.CHROME_PATH,
  "C:\\Program Files\\Chromium\\Application\\chrome.exe",
  "C:\\Program Files (x86)\\Chromium\\Application\\chrome.exe",
  "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
  "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
];

function fileExists(filePath) {
  try {
    return Boolean(filePath && require("fs").existsSync(filePath));
  } catch {
    return false;
  }
}

function detectChromiumExecutable() {
  for (const candidate of CANDIDATE_EXECUTABLES) {
    if (fileExists(candidate)) {
      return candidate;
    }
  }
  return null;
}

function normalizeText(value) {
  return String(value || "")
    .replace(/\s+/g, " ")
    .trim();
}

function isUseful(value) {
  const text = normalizeText(value);
  return text.length > 0 && text !== "null" && text !== "undefined";
}

async function safeText(locator) {
  try {
    return normalizeText(await locator.first().textContent({ timeout: 2500 }));
  } catch {
    return "";
  }
}

async function safeAttribute(locator, name) {
  try {
    const value = await locator.first().getAttribute(name, { timeout: 2500 });
    return normalizeText(value);
  } catch {
    return "";
  }
}

async function dismissConsent(page) {
  const candidates = [
    page.getByRole("button", { name: /accept all/i }),
    page.getByRole("button", { name: /accept/i }),
    page.getByRole("button", { name: /i agree/i }),
    page.getByText(/accept all/i),
  ];

  for (const candidate of candidates) {
    try {
      if (await candidate.count()) {
        await candidate.first().click({ timeout: 2000 });
        await page.waitForTimeout(1000);
        return;
      }
    } catch {
      // Ignore consent handling failures and continue.
    }
  }
}

async function collectListingUrls(page, maxResults) {
  const collected = new Set();
  const feed = page.locator('[role="feed"]');
  const feedExists = await feed.count().catch(() => 0);
  const scrollTarget = feedExists ? feed.first() : page;

  let staleRounds = 0;
  let lastCount = 0;

  for (let step = 0; step < 30 && collected.size < maxResults && staleRounds < 3; step += 1) {
    const urls = await page
      .locator('a[href*="/maps/place/"]')
      .evaluateAll((anchors) =>
        anchors
          .map((anchor) => anchor.href || anchor.getAttribute("href"))
          .filter(Boolean)
      )
      .catch(() => []);

    for (const url of urls) {
      if (collected.size >= maxResults) {
        break;
      }
      try {
        collected.add(new URL(url, page.url()).toString());
      } catch {
        // Skip malformed URLs.
      }
    }

    if (typeof page._leadFinderProgress === "function") {
      page._leadFinderProgress({
        phase: "collecting",
        step,
        total: maxResults,
        current: collected.size,
        message: `Collected ${collected.size} listing links`,
      });
    }

    if (collected.size === lastCount) {
      staleRounds += 1;
    } else {
      staleRounds = 0;
      lastCount = collected.size;
    }

    try {
      await scrollTarget.evaluate((node) => {
        if (node && "scrollBy" in node) {
          node.scrollBy(0, Math.max(900, node.scrollHeight * 0.75));
        } else {
          window.scrollBy(0, window.innerHeight * 0.75);
        }
      });
    } catch {
      await page.mouse.wheel(0, 2500).catch(() => {});
    }

    await page.waitForTimeout(1200);
  }

  return Array.from(collected).slice(0, maxResults);
}

async function extractListingDetails(page, placeUrl) {
  await page.goto(placeUrl, { waitUntil: "domcontentloaded", timeout: 45000 });
  await page.waitForLoadState("networkidle", { timeout: 10000 }).catch(() => {});
  await page.waitForTimeout(1200);

  const name = await safeText(page.locator("h1"));
  const address = await safeText(page.locator('button[data-item-id="address"]'));
  let phone = "";
  for (const candidate of [
    page.locator('button[data-item-id^="phone"]'),
    page.locator('a[href^="tel:"]'),
  ]) {
    phone = await safeText(candidate);
    if (phone) {
      break;
    }
  }
  const website =
    (await safeAttribute(page.locator('a[data-item-id="authority"]'), "href")) ||
    (await safeAttribute(page.locator('a[aria-label*="Website"]'), "href")) ||
    "";
  const rating =
    (await safeAttribute(page.locator('div[role="img"][aria-label*="stars"]'), "aria-label")) ||
    (await safeAttribute(page.locator('span[aria-label*="stars"]'), "aria-label")) ||
    (await safeText(page.locator('[data-testid="star-rating"]'))) ||
    "";
  const category =
    (await safeText(page.locator('button[jsaction*="pane.rating.category"]'))) ||
    (await safeText(page.locator('[data-item-id="title"] + div'))) ||
    "";

  const details = {
    name,
    mapsUrl: page.url(),
    address,
    phone: normalizeText(phone).replace(/^Call\s*/i, ""),
    rating: normalizeText(rating).replace(/^\D+/, ""),
    website,
    category,
  };

  return details;
}

function dedupeResults(rows) {
  const seen = new Set();
  return rows.filter((row) => {
    const key = normalizeText(row.mapsUrl || row.name || "").toLowerCase();
    if (!key || seen.has(key)) {
      return false;
    }
    seen.add(key);
    return true;
  });
}

async function scrapeGoogleMaps({
  keyword,
  location,
  maxResults = 25,
  headless = false,
  executablePath,
  onProgress,
}) {
  const browser = await chromium.launch({
    executablePath,
    headless,
    args: [
      "--no-first-run",
      "--disable-blink-features=AutomationControlled",
      "--start-maximized",
    ],
  });

  const context = await browser.newContext({
    viewport: null,
    locale: "en-US",
    geolocation: { longitude: 3.3792, latitude: 6.5244 },
    permissions: ["geolocation"],
  });
  const page = await context.newPage();
  page._leadFinderProgress = typeof onProgress === "function" ? onProgress : null;

  try {
    const query = normalizeText([keyword, location].filter(Boolean).join(" "));
    const searchUrl = `https://www.google.com/maps/search/${encodeURIComponent(query)}`;
    if (page._leadFinderProgress) {
      page._leadFinderProgress({
        phase: "starting",
        total: maxResults,
        current: 0,
        message: `Opening Google Maps for ${query}`,
      });
    }
    await page.goto(searchUrl, { waitUntil: "domcontentloaded", timeout: 45000 });
    await page.waitForLoadState("networkidle", { timeout: 10000 }).catch(() => {});
    await dismissConsent(page);
    await page.waitForTimeout(2500);

    const listingUrls = await collectListingUrls(page, maxResults);
    const results = [];

    for (let i = 0; i < listingUrls.length; i += 1) {
      const placeUrl = listingUrls[i];
      if (page._leadFinderProgress) {
        page._leadFinderProgress({
          phase: "extracting",
          total: listingUrls.length,
          current: i,
          message: `Extracting lead ${i + 1} of ${listingUrls.length}`,
        });
      }
      try {
        const detail = await extractListingDetails(page, placeUrl);
        if (!isUseful(detail.name)) {
          continue;
        }
        results.push(detail);
      } catch (error) {
        results.push({
          name: "",
          mapsUrl: placeUrl,
          address: "",
          phone: "",
          rating: "",
          website: "",
          category: "",
          error: error.message,
        });
      }
    }

    if (page._leadFinderProgress) {
      page._leadFinderProgress({
        phase: "cleaning",
        total: results.length,
        current: results.length,
        message: "Cleaning and deduplicating results",
      });
    }

    const cleaned = dedupeResults(
      results.filter((row) => isUseful(row.name) || isUseful(row.mapsUrl))
    );

    return cleaned
      .filter((row) => isUseful(row.name))
      .map((row) => ({
        name: row.name,
        mapsUrl: row.mapsUrl,
        address: row.address || "",
        phone: row.phone || "",
        rating: row.rating || "",
        website: row.website || "",
        category: row.category || "",
      }));
  } finally {
    if (page._leadFinderProgress) {
      page._leadFinderProgress({
        phase: "finished",
        total: maxResults,
        current: maxResults,
        message: "Scrape complete",
      });
    }
    await context.close().catch(() => {});
    await browser.close().catch(() => {});
  }
}

module.exports = {
  scrapeGoogleMaps,
  detectChromiumExecutable,
};
