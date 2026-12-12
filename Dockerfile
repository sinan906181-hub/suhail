# Production full-stack container for MAGIC CHAT (Express + WebSockets + SQLite + Vite SPA)
FROM node:22-slim

WORKDIR /app

# Install dependencies cleanly
COPY package.json ./
COPY bun.lock* package-lock.json* ./
RUN npm install --no-audit --no-fund

# Copy application source and initial SQLite seed database
COPY . .

# Build frontend assets into /app/dist
RUN npm run build

# Prepare persistent SQLite & uploads mount directory (/var/data) and ensure non-root node user owns both /app and /var/data
RUN mkdir -p /app/data /var/data /var/data/uploads && chown -R node:node /app /var/data

USER node

ENV NODE_ENV=production
ENV PORT=8080
ENV DATABASE_PATH=/var/data/magic-chat.db
ENV UPLOADS_DIR=/var/data/uploads
VOLUME ["/var/data"]
EXPOSE 8080

CMD ["npm", "start"]
