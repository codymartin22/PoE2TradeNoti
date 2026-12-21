# syntax=docker/dockerfile:1

FROM node:22-bookworm-slim AS base

# Cài font chữ để @resvg/resvg-js render thẻ PoE 2 Item Card PNG sắc nét trên Linux
RUN apt-get update && apt-get install -y --no-install-recommends \
    ca-certificates \
    fontconfig \
    fonts-dejavu-core \
    fonts-liberation \
    && fc-cache -f \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

# Cài dependencies trước để tận dụng Docker layer cache
COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

# Copy mã nguồn ứng dụng
COPY src ./src

ENV NODE_ENV=production

EXPOSE 3000

# Chạy bằng user không có quyền root
USER node

CMD ["node", "src/index.js"]
