FROM node:18-bookworm

# Install Playwright system dependencies
RUN apt-get update && apt-get install -y \
    libgbm1 \
    libnss3 \
    libnspr4 \
    libdbus-1-3 \
    libatk1.0-0 \
    libatk-bridge2.0-0 \
    libcups2 \
    libdrm2 \
    libxcomposite1 \
    libxdamage1 \
    libxfixes3 \
    libxrandr2 \
    libxkbcommon0 \
    libpango-1.0-0 \
    libcairo2 \
    libxcb1 \
    libx11-6 \
    libfontconfig1 \
    fonts-dejavu \
    wget \
    && rm -rf /var/lib/apt/lists/*

# Create app directory
WORKDIR /home/container

# Copy package files
COPY package*.json ./

# Install npm dependencies
RUN npm install

# Pre-install Playwright Chromium (avoids runtime download)
RUN npx playwright install chromium

# Copy app files
COPY . .

# Set entrypoint
ENTRYPOINT ["bash", "start.sh"]
