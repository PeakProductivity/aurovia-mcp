FROM node:22-alpine

WORKDIR /app

COPY package.json LICENSE README.md server.json glama.json ./
COPY install.mjs security.mjs ./
COPY hooks ./hooks
COPY mcp-server ./mcp-server

RUN npm install --omit=dev --no-audit --no-fund

USER node

ENTRYPOINT ["node", "/app/mcp-server/index.mjs"]
