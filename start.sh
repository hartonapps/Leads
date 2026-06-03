#!/bin/bash
set -e
echo "Installing Playwright Chromium..."
npx playwright install chromium
echo "Starting Telegram bot..."
node telegram-bot.js
