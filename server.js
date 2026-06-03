const http = require("http");
const fs = require("fs");
const path = require("path");
const { scrapeGoogleMaps, detectChromiumExecutable } = require("./scraper");

const PORT = Number(process.env.PORT || 3000);
const PUBLIC_DIR = path.join(__dirname, "public");

let activeJob = null;

function sendJson(res, statusCode, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(statusCode, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(body),
    "Cache-Control": "no-store",
  });
  res.end(body);
}

function sendFile(res, filePath, contentType) {
  try {
    const data = fs.readFileSync(filePath);
    res.writeHead(200, {
      "Content-Type": contentType,
      "Content-Length": data.length,
      "Cache-Control": "no-store",
    });
    res.end(data);
  } catch (error) {
    res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("Not found");
  }
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on("data", (chunk) => {
      chunks.push(chunk);
      if (chunks.reduce((sum, part) => sum + part.length, 0) > 1_000_000) {
        reject(new Error("Request body too large"));
        req.destroy();
      }
    });
    req.on("end", () => {
      const raw = Buffer.concat(chunks).toString("utf8");
      if (!raw) {
        resolve({});
        return;
      }
      try {
        resolve(JSON.parse(raw));
      } catch (error) {
        reject(new Error("Invalid JSON body"));
      }
    });
    req.on("error", reject);
  });
}

function normalizeInput(value) {
  return String(value || "").trim();
}

function buildCsv(rows) {
  const headers = [
    "Business Name",
    "Google Maps Link",
    "Address",
    "Phone Number",
    "Rating",
    "Website",
    "Category",
  ];

  const escapeCell = (value) => {
    const text = value == null ? "" : String(value);
    const escaped = text.replace(/"/g, '""');
    return /[",\n\r]/.test(escaped) ? `"${escaped}"` : escaped;
  };

  return [headers, ...rows.map((row) => [
    row.name,
    row.mapsUrl,
    row.address,
    row.phone,
    row.rating,
    row.website,
    row.category,
  ])]
    .map((line) => line.map(escapeCell).join(","))
    .join("\n");
}

async function handleSearch(req, res) {
  if (activeJob) {
    sendJson(res, 409, {
      error: "A scrape is already running. Wait for it to finish before starting another.",
    });
    return;
  }

  let body;
  try {
    body = await readBody(req);
  } catch (error) {
    sendJson(res, 400, { error: error.message });
    return;
  }

  const keyword = normalizeInput(body.keyword);
  const location = normalizeInput(body.location);
  const maxResults = Math.min(Math.max(Number(body.maxResults || 25), 1), 200);
  const headless = Boolean(body.headless);
  const concurrency = Math.min(Math.max(Number(body.concurrency || process.env.CONCURRENCY || 3), 1), 12);

  if (!keyword || !location) {
    sendJson(res, 400, {
      error: "Both keyword and location are required.",
    });
    return;
  }

  const chromiumPath = detectChromiumExecutable();
  if (!chromiumPath) {
    // Don't fail — try to use Playwright's bundled browser if available (postinstall)
    console.warn('No Chromium/Chrome executable detected; attempting to use Playwright bundled browser if installed.');
  }

  const job = {
    startedAt: new Date().toISOString(),
    keyword,
    location,
  };
  activeJob = job;

  try {
    const results = await scrapeGoogleMaps(Object.assign(
      {
        keyword,
        location,
        maxResults,
        headless,
        concurrency,
      },
      chromiumPath ? { executablePath: chromiumPath } : {}
    ));

    sendJson(res, 200, {
      query: { keyword, location, maxResults, headless },
      count: results.length,
      results,
      csv: buildCsv(results),
      startedAt: job.startedAt,
      finishedAt: new Date().toISOString(),
      browserPath: chromiumPath || null,
    });
  } catch (error) {
    sendJson(res, 500, {
      error: error && error.message ? error.message : "Scrape failed.",
    });
  } finally {
    activeJob = null;
  }
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);

  if (req.method === "GET" && url.pathname === "/api/health") {
    sendJson(res, 200, {
      ok: true,
      chromiumPath: detectChromiumExecutable(),
    });
    return;
  }

  if (req.method === "POST" && url.pathname === "/api/search") {
    await handleSearch(req, res);
    return;
  }

  if (req.method === "GET" && url.pathname === "/") {
    sendFile(res, path.join(PUBLIC_DIR, "index.html"), "text/html; charset=utf-8");
    return;
  }

  if (req.method === "GET" && url.pathname === "/styles.css") {
    sendFile(res, path.join(PUBLIC_DIR, "styles.css"), "text/css; charset=utf-8");
    return;
  }

  if (req.method === "GET" && url.pathname === "/app.js") {
    sendFile(res, path.join(PUBLIC_DIR, "app.js"), "application/javascript; charset=utf-8");
    return;
  }

  res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
  res.end("Not found");
});

server.listen(PORT, () => {
  console.log(`Maps Lead Finder running on http://localhost:${PORT}`);
});
