FROM node:22-alpine
WORKDIR /app
COPY controller.mjs gateway-lifecycle.mjs window-store.mjs closer-server.mjs expiry-sweep.mjs ./
USER node
CMD ["node", "closer-server.mjs"]
