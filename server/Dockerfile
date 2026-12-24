FROM node:22-bookworm-slim
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts --no-audit --no-fund
COPY --chown=node:node api.mjs firestore-store.mjs provider.mjs start.mjs usage.mjs ./
USER node
EXPOSE 8080
CMD ["node", "start.mjs"]
