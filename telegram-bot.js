require('dotenv').config();
const fs = require('fs');
const os = require('os');
const path = require('path');
const TelegramBot = require('node-telegram-bot-api');
const { scrapeGoogleMaps, detectChromiumExecutable } = require('./scraper');

const token = process.env.TELEGRAM_TOKEN || process.env.TELEGRAM_TOKEN;
if (!token) {
  console.error('TELEGRAM_TOKEN is not set. Set env var and restart.');
  process.exit(1);
}

const bot = new TelegramBot(token, { polling: true });

// In-memory per-chat session state for interactive flows
const sessions = new Map();

function resetSession(chatId) {
  sessions.delete(String(chatId));
}

function getSession(chatId) {
  const key = String(chatId);
  if (!sessions.has(key)) sessions.set(key, {});
  return sessions.get(key);
}

function buildCsv(rows) {
  const headers = [
    'Business Name',
    'Google Maps Link',
    'Address',
    'Phone Number',
    'Rating',
    'Website',
    'Category',
    'Email',
  ];
  const escapeCell = (value) => {
    const text = value == null ? '' : String(value);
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
    row.email || '',
  ])]
    .map((line) => line.map(escapeCell).join(','))
    .join('\n');
}

bot.onText(/\/start/, (msg) => {
  const chatId = msg.chat.id;
  resetSession(chatId);
  bot.sendMessage(chatId, 'Welcome — Maps Scraper bot.\nUse the button below to start an interactive scrape or send /scrape <keyword> | <location> | [maxResults].', {
    reply_markup: {
      inline_keyboard: [[{ text: 'Start Scrape', callback_data: 'start_scrape' }]],
    },
  });
});

bot.onText(/\/cancel/, async (msg) => {
  const chatId = msg.chat.id;
  const session = sessions.get(String(chatId));
  if (session && session.isRunning && session.controller) {
    try {
      session.controller.abort();
    } catch {}
    await bot.sendMessage(chatId, 'Cancel requested — attempting to stop the running scrape.');
    return;
  }
  resetSession(chatId);
  await bot.sendMessage(chatId, 'Scrape canceled.');
});

bot.onText(/\/status/, async (msg) => {
  const chatId = msg.chat.id;
  const session = sessions.get(String(chatId));
  if (!session || !session.isRunning) {
    await bot.sendMessage(chatId, 'No active scrape for this chat.');
    return;
  }
  const p = session.progress || {};
  const current = p.current || 0;
  const total = p.total || session.maxResults || 0;
  const phase = p.phase || 'running';
  const message = p.message || '';
  await bot.sendMessage(chatId, `Status: ${phase}\n${current}/${total} ${message}`);
});

// Legacy quick command: /scrape keyword | location | max
bot.onText(/\/scrape (.+)/, async (msg, match) => {
  const chatId = msg.chat.id;
  const session = getSession(chatId);
  const parts = match[1].split('|').map((s) => s.trim()).filter(Boolean);
  const keyword = parts[0] || '';
  const location = parts[1] || '';
  const maxResults = Math.min(Math.max(Number(parts[2]) || 25, 1), 200);

  if (!keyword || !location) {
    await bot.sendMessage(chatId, 'Usage: /scrape <keyword> | <location> | [maxResults]');
    return;
  }

  const chromiumPath = detectChromiumExecutable();
  if (!chromiumPath) {
    await bot.sendMessage(chatId, 'Warning: No Chromium/Chrome executable auto-detected. Bot will attempt to use Playwright bundled browser (ensure postinstall ran).');
  }

  let statusMessage = await bot.sendMessage(chatId, `Starting scrape for "${keyword}" in "${location}"\nScraped 0/${maxResults}`);
  const messageId = statusMessage.message_id;

  const onProgress = async (ev) => {
    try {
      // ev: { phase, total, current, message }
      // store progress in session so /status can read it
      session.progress = ev;
      session.isRunning = true;
      const text = `Scraping: ${keyword} | ${location}\n${ev.message || ''}`;
      await bot.editMessageText(text, { chat_id: chatId, message_id: messageId }).catch(() => {});
    } catch (e) {
      // ignore edit failures
    }
  };

  try {
    // attach abort controller for this chat/session
    session.controller = new AbortController();
    session.maxResults = maxResults;
    session.isRunning = true;
    const concurrency = Math.min(Math.max(Number(process.env.CONCURRENCY || 3), 1), 12);
    const results = await scrapeGoogleMaps(Object.assign(
      {
        keyword,
        location,
        maxResults,
        headless: true,
        onProgress,
        signal: session.controller.signal,
        concurrency,
      },
      chromiumPath ? { executablePath: chromiumPath } : {}
    ));

    const csv = buildCsv(results);
    const tmpName = `${keyword.replace(/\W+/g, '_')}_${Date.now()}.csv`;
    const tmpPath = path.join(os.tmpdir(), tmpName);
    try {
      fs.writeFileSync(tmpPath, csv, 'utf8');
      if (results.length < maxResults) {
        await bot.editMessageText(`Scrape complete. Found ${results.length} of requested ${maxResults} leads. Sending what I found...`, { chat_id: chatId, message_id: messageId }).catch(() => {});
      } else {
        await bot.editMessageText(`Scrape complete. Found ${results.length} leads. Sending CSV...`, { chat_id: chatId, message_id: messageId }).catch(() => {});
      }
      await bot.sendDocument(chatId, tmpPath).catch(async () => {
        await bot.sendMessage(chatId, 'Could not upload CSV file. Sending JSON output instead.');
        await bot.sendMessage(chatId, JSON.stringify(results.slice(0, 20), null, 2));
      });
    } finally {
      try { fs.unlinkSync(tmpPath); } catch (_) {}
    }
  } catch (error) {
    await bot.editMessageText(`Scrape failed: ${error && error.message ? error.message : error}`, { chat_id: chatId, message_id: messageId }).catch(() => {});
  } finally {
    session.isRunning = false;
    try { delete session.controller; } catch {}
    resetSession(chatId);
  }
});

// Interactive start via /scrape with no args or via Start Scrape button
bot.onText(/\/scrape$/, (msg) => {
  const chatId = msg.chat.id;
  resetSession(chatId);
  const session = getSession(chatId);
  session.step = 'awaiting_keyword';
  bot.sendMessage(chatId, 'What keyword should we search for? (e.g. pizza, coffee shop)\nSend /cancel to stop.');
});

bot.on('callback_query', async (q) => {
  const data = q.data;
  const chatId = q.message.chat.id;
  const session = getSession(chatId);

  if (data === 'start_scrape') {
    resetSession(chatId);
    const s = getSession(chatId);
    s.step = 'awaiting_keyword';
    await bot.answerCallbackQuery(q.id).catch(() => {});
    await bot.sendMessage(chatId, 'What keyword should we search for? (e.g. pizza, coffee shop)\nSend /cancel to stop.');
    return;
  }

  if (data === 'cancel') {
    resetSession(chatId);
    await bot.answerCallbackQuery(q.id, { text: 'Canceled' }).catch(() => {});
    await bot.sendMessage(chatId, 'Scrape canceled.');
    return;
  }

  if (data.startsWith('max_')) {
    const val = data.replace('max_', '');
    session.maxResults = Number(val) || 25;
    session.step = 'confirm';
    await bot.answerCallbackQuery(q.id).catch(() => {});
    await bot.sendMessage(chatId, `Got it — keyword: "${session.keyword}", location: "${session.location}", max results: ${session.maxResults}. Starting scrape...`);
    startScrapeFromSession(chatId, session);
    return;
  }

  if (data === 'max_custom') {
    session.step = 'awaiting_custom_max';
    await bot.answerCallbackQuery(q.id).catch(() => {});
    await bot.sendMessage(chatId, 'Send the max number of results (1-200).');
    return;
  }
});

bot.on('message', async (msg) => {
  const chatId = msg.chat.id;
  const text = (msg.text || '').trim();
  const session = sessions.get(String(chatId));

  // If there is no active session or message is a command, ignore here
  if (!session || text.startsWith('/')) return;

  if (session.step === 'awaiting_keyword') {
    session.keyword = text;
    session.step = 'awaiting_location';
    await bot.sendMessage(chatId, 'Which location (city, state or address)?');
    return;
  }

  if (session.step === 'awaiting_location') {
    session.location = text;
    session.step = 'awaiting_max';
    await bot.sendMessage(chatId, 'How many leads? Choose or send a number.', {
      reply_markup: {
        inline_keyboard: [
          [
            { text: '10', callback_data: 'max_10' },
            { text: '25', callback_data: 'max_25' },
            { text: '50', callback_data: 'max_50' },
            { text: '100', callback_data: 'max_100' },
          ],
          [{ text: 'Custom', callback_data: 'max_custom' }, { text: 'Cancel', callback_data: 'cancel' }],
        ],
      },
    });
    return;
  }

  if (session.step === 'awaiting_custom_max') {
    const n = Number(text || 0);
    if (!Number.isFinite(n) || n < 1 || n > 200) {
      await bot.sendMessage(chatId, 'Please send a number between 1 and 200.');
      return;
    }
    session.maxResults = Math.min(Math.max(n, 1), 200);
    session.step = 'confirm';
    await bot.sendMessage(chatId, `Starting scrape for "${session.keyword}" in "${session.location}" with max ${session.maxResults} leads.`);
    startScrapeFromSession(chatId, session);
    return;
  }
});

async function startScrapeFromSession(chatId, session) {
  const { keyword, location, maxResults = 25 } = session;
  const chromiumPath = detectChromiumExecutable();
  if (!chromiumPath) {
    await bot.sendMessage(chatId, 'Warning: No Chromium/Chrome executable auto-detected. Bot will attempt to use Playwright bundled browser (ensure postinstall ran).');
  }

  let statusMessage = await bot.sendMessage(chatId, `Starting scrape for "${keyword}" in "${location}"\nScraped 0/${maxResults}`);
  const messageId = statusMessage.message_id;

  const onProgress = async (ev) => {
    try {
      // Build a compact progress text
      const current = ev.current || 0;
      const total = ev.total || maxResults;
      const nameText = ev.phase === 'extracted' && ev.message ? ` - ${ev.message.replace(/^Scraped \d+\/.+ - /, '')}` : '';
      const text = `Scraping: ${keyword} | ${location}\n${current}/${total}${nameText}`;
      await bot.editMessageText(text, { chat_id: chatId, message_id: messageId }).catch(() => {});
    } catch (e) {
      // ignore
    }
  };

  try {
    session.controller = new AbortController();
    session.maxResults = maxResults;
      session.isRunning = true;
      const concurrency = Math.min(Math.max(Number(process.env.CONCURRENCY || 3), 1), 12);
    const results = await scrapeGoogleMaps(Object.assign(
      {
        keyword,
        location,
        maxResults,
        headless: true,
        onProgress,
        signal: session.controller.signal,
          concurrency,
      },
      chromiumPath ? { executablePath: chromiumPath } : {}
    ));

    const csv = buildCsv(results);
    const requested = session.maxResults || maxResults || 0;
    const tmpName = `${keyword.replace(/\W+/g, '_')}_${Date.now()}.csv`;
    const tmpPath = path.join(os.tmpdir(), tmpName);
    try {
      fs.writeFileSync(tmpPath, csv, 'utf8');
      if (results.length < requested) {
        await bot.editMessageText(`Scrape complete. Found ${results.length} of requested ${requested} leads. Sending what I found...`, { chat_id: chatId, message_id: messageId }).catch(() => {});
      } else {
        await bot.editMessageText(`Scrape complete. Found ${results.length} leads. Sending CSV...`, { chat_id: chatId, message_id: messageId }).catch(() => {});
      }
      await bot.sendDocument(chatId, tmpPath).catch(async () => {
        await bot.sendMessage(chatId, 'Could not upload CSV file. Sending JSON output instead.');
        await bot.sendMessage(chatId, JSON.stringify(results.slice(0, 20), null, 2));
      });
    } finally {
      try { fs.unlinkSync(tmpPath); } catch (_) {}
    }
  } catch (error) {
    await bot.editMessageText(`Scrape failed: ${error && error.message ? error.message : error}`, { chat_id: chatId, message_id: messageId }).catch(() => {});
  } finally {
    resetSession(chatId);
  }
}

console.log('Telegram bot started.');
