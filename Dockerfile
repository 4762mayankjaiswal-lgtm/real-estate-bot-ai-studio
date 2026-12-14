# Multi-stage Production Dockerfile for Atelier Estate AI CRM (Self-Hosted VPS)
FROM node:22-alpine AS builder

WORKDIR /app

COPY package.json package-lock.json* ./
RUN npm ci || npm install

COPY . .
RUN npm run build

FROM node:22-alpine AS runner

WORKDIR /app
ENV NODE_ENV=production
ENV PORT=3000

COPY package.json package-lock.json* ./
RUN npm ci --omit=dev || npm install --omit=dev

# tsx is required at runtime to execute server.ts cleanly in ESM mode
RUN npm install -g tsx

COPY --from=builder /app/dist ./dist
COPY --from=builder /app/server.ts ./server.ts
COPY --from=builder /app/server ./server
COPY --from=builder /app/public ./public

# Persistent isolated tenant vault directory
RUN mkdir -p /app/.vault/tenants

EXPOSE 3000

CMD ["tsx", "server.ts"]
