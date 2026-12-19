FROM node:22-alpine

WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

COPY src ./src
COPY server.json README.md LICENSE ./

USER node

ENV NODE_ENV=production

ENTRYPOINT ["node", "src/index.js"]
