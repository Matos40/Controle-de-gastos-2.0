FROM node:22-bookworm-slim
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund
COPY admin-read.mjs server.mjs trial-quota.mjs continuous-quota.mjs ./
USER node
CMD ["node", "server.mjs"]
