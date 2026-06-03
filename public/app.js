const state = {
  results: [],
  csv: "",
  loading: false,
  loadingTick: 0,
  loadingTimer: null,
};

const els = {
  form: document.getElementById("searchForm"),
  keyword: document.getElementById("keyword"),
  location: document.getElementById("location"),
  maxResults: document.getElementById("maxResults"),
  headless: document.getElementById("headless"),
  searchButton: document.getElementById("searchButton"),
  downloadButton: document.getElementById("downloadButton"),
  resultsBody: document.getElementById("resultsBody"),
  summaryText: document.getElementById("summaryText"),
  lastQuery: document.getElementById("lastQuery"),
  resultCount: document.getElementById("resultCount"),
  statusLabel: document.getElementById("statusLabel"),
  statusMessage: document.getElementById("statusMessage"),
  statusDot: document.getElementById("statusDot"),
  rowTemplate: document.getElementById("rowTemplate"),
};

const loadingPhases = [
  "Launching Chromium and opening Google Maps.",
  "Resolving the results list and loading more leads.",
  "Extracting business names, addresses, phones, and links.",
  "Cleaning and deduplicating rows for export.",
];

function escapeCsvCell(value) {
  const text = value == null ? "" : String(value);
  const escaped = text.replace(/"/g, '""');
  return /[",\n\r]/.test(escaped) ? `"${escaped}"` : escaped;
}

function downloadCsv(csvText, filename) {
  const blob = new Blob([csvText], { type: "text/csv;charset=utf-8;" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

function formatRating(value) {
  const text = String(value || "").trim();
  if (!text) {
    return "";
  }
  const match = text.match(/(\d+(?:\.\d+)?)/);
  return match ? `${match[1]} / 5` : text;
}

function shortUrl(value) {
  try {
    const url = new URL(value);
    return url.hostname.replace(/^www\./, "");
  } catch {
    return value;
  }
}

function setStatus({ label, message, active = false }) {
  els.statusLabel.textContent = label;
  els.statusMessage.textContent = message;
  els.statusDot.classList.toggle("active", active);
}

function setLoading(loading) {
  state.loading = loading;
  els.form.classList.toggle("is-loading", loading);
  els.searchButton.disabled = loading;
  els.downloadButton.disabled = loading || state.results.length === 0;

  if (loading) {
    state.loadingTick = 0;
    setStatus({
      label: "Working",
      message: loadingPhases[0],
      active: true,
    });

    state.loadingTimer = window.setInterval(() => {
      state.loadingTick = (state.loadingTick + 1) % loadingPhases.length;
      els.statusMessage.textContent = loadingPhases[state.loadingTick];
    }, 2400);
    return;
  }

  if (state.loadingTimer) {
    window.clearInterval(state.loadingTimer);
    state.loadingTimer = null;
  }
}

function updateSummary() {
  const total = state.results.length;
  const withPhone = state.results.filter((row) => row.phone).length;
  const withWebsite = state.results.filter((row) => row.website).length;
  const withAddress = state.results.filter((row) => row.address).length;

  els.resultCount.textContent = String(total);
  els.summaryText.textContent =
    total === 0
      ? "No results loaded yet."
      : `${total} leads, ${withPhone} phones, ${withWebsite} websites, ${withAddress} addresses.`;
}

function resetEmptyState() {
  els.resultsBody.innerHTML = `
    <tr class="empty-row">
      <td colspan="6">Run a search to populate the table with structured lead data.</td>
    </tr>
  `;
}

function renderResults(rows) {
  state.results = rows;
  els.resultsBody.innerHTML = "";

  if (!rows.length) {
    resetEmptyState();
    updateSummary();
    return;
  }

  for (const row of rows) {
    const fragment = els.rowTemplate.content.cloneNode(true);
    const tr = fragment.querySelector("tr");
    const nameEl = fragment.querySelector(".name");
    const categoryEl = fragment.querySelector(".category");
    const addressEl = fragment.querySelector(".address");
    const phoneEl = fragment.querySelector(".phone");
    const ratingEl = fragment.querySelector(".rating");
    const websiteEl = fragment.querySelector(".website");
    const mapsEl = fragment.querySelector(".maps");

    nameEl.textContent = row.name || "Unnamed business";
    categoryEl.textContent = row.category || "Google Maps listing";

    addressEl.textContent = row.address || "Not available";
    addressEl.className = row.address ? "address" : "address muted";

    if (row.phone) {
      const phoneLink = document.createElement("a");
      phoneLink.className = "link-chip";
      phoneLink.href = `tel:${row.phone.replace(/[^\d+]/g, "")}`;
      phoneLink.textContent = row.phone;
      phoneLink.target = "_blank";
      phoneLink.rel = "noreferrer";
      phoneEl.appendChild(phoneLink);
    } else {
      phoneEl.textContent = "Not available";
      phoneEl.className = "phone muted";
    }

    const rating = formatRating(row.rating);
    if (rating) {
      const badge = document.createElement("span");
      badge.className = "rating-badge";
      badge.textContent = rating;
      ratingEl.appendChild(badge);
    } else {
      ratingEl.textContent = "Not available";
      ratingEl.className = "rating muted";
    }

    if (row.website) {
      const link = document.createElement("a");
      link.className = "link-chip";
      link.href = row.website;
      link.target = "_blank";
      link.rel = "noreferrer";
      link.textContent = shortUrl(row.website);
      websiteEl.appendChild(link);
    } else {
      websiteEl.textContent = "Not available";
      websiteEl.className = "website muted";
    }

    if (row.mapsUrl) {
      const link = document.createElement("a");
      link.className = "link-chip";
      link.href = row.mapsUrl;
      link.target = "_blank";
      link.rel = "noreferrer";
      link.textContent = "Open maps";
      mapsEl.appendChild(link);
    } else {
      mapsEl.textContent = "Unavailable";
      mapsEl.className = "maps muted";
    }

    els.resultsBody.appendChild(fragment);
  }

  updateSummary();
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

  return [headers]
    .concat(
      rows.map((row) => [
        row.name,
        row.mapsUrl,
        row.address,
        row.phone,
        row.rating,
        row.website,
        row.category,
      ])
    )
    .map((line) => line.map(escapeCsvCell).join(","))
    .join("\n");
}

function applyLastQuery(query) {
  const value = `${query.keyword || ""} • ${query.location || ""}`.trim();
  els.lastQuery.textContent = value || "None";
}

async function handleSearch(event) {
  event.preventDefault();

  const keyword = els.keyword.value.trim();
  const location = els.location.value.trim();
  const maxResults = Number(els.maxResults.value || 25);
  const headless = els.headless.checked;

  if (!keyword || !location) {
    setStatus({
      label: "Input required",
      message: "Provide both a keyword and a location before searching.",
      active: false,
    });
    return;
  }

  setLoading(true);
  els.downloadButton.disabled = true;
  applyLastQuery({ keyword, location });

  const controller = new AbortController();
  const timeout = window.setTimeout(() => controller.abort(), 120000);

  try {
    const response = await fetch("/api/search", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ keyword, location, maxResults, headless }),
      signal: controller.signal,
    });

    const payload = await response.json();

    if (!response.ok) {
      throw new Error(payload.error || "Search failed.");
    }

    renderResults(payload.results || []);
    state.csv = payload.csv || buildCsv(payload.results || []);

    setStatus({
      label: "Complete",
      message: `Scrape finished for ${keyword} in ${location}. ${payload.count} businesses loaded.`,
      active: false,
    });
    els.downloadButton.disabled = state.results.length === 0;
  } catch (error) {
    const message =
      error.name === "AbortError"
        ? "The request timed out after 120 seconds."
        : error.message || "Search failed.";

    setStatus({
      label: "Error",
      message,
      active: false,
    });
  } finally {
    window.clearTimeout(timeout);
    setLoading(false);
  }
}

function wireEvents() {
  els.form.addEventListener("submit", handleSearch);

  els.downloadButton.addEventListener("click", () => {
    if (!state.results.length) {
      return;
    }
    const csv = state.csv || buildCsv(state.results);
    const now = new Date();
    const stamp = now.toISOString().replace(/[:.]/g, "-");
    downloadCsv(csv, `maps-leads-${stamp}.csv`);
  });
}

function hydrateFromStorage() {
  const last = localStorage.getItem("mapsLeadFinder:lastQuery");
  if (last) {
    try {
      const parsed = JSON.parse(last);
      if (parsed.keyword) els.keyword.value = parsed.keyword;
      if (parsed.location) els.location.value = parsed.location;
      if (parsed.maxResults) els.maxResults.value = parsed.maxResults;
      if (typeof parsed.headless === "boolean") els.headless.checked = parsed.headless;
      applyLastQuery(parsed);
    } catch {
      // Ignore storage corruption.
    }
  }
}

function persistQuery() {
  const payload = {
    keyword: els.keyword.value.trim(),
    location: els.location.value.trim(),
    maxResults: Number(els.maxResults.value || 25),
    headless: els.headless.checked,
  };
  localStorage.setItem("mapsLeadFinder:lastQuery", JSON.stringify(payload));
}

wireEvents();
hydrateFromStorage();
updateSummary();
resetEmptyState();
setStatus({
  label: "Idle",
  message: "Enter a keyword and location to start a new scrape session.",
  active: false,
});

els.form.addEventListener("input", persistQuery);
