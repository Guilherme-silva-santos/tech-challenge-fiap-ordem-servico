FROM node:22-alpine AS build

WORKDIR /app

COPY package*.json ./
RUN npm ci

COPY . .

RUN npx prisma generate
RUN npm run build
RUN npm prune --omit=dev

FROM build AS runtime-deps

RUN npm uninstall --omit=dev --omit=peer --ignore-scripts --no-audit --no-fund prisma

FROM node:22-alpine AS migrate

WORKDIR /app

ENV NODE_ENV=production

COPY --from=build /app/package*.json ./
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/prisma ./prisma
COPY --from=build /app/prisma.config.ts ./

USER node

CMD ["node_modules/.bin/prisma", "migrate", "deploy"]

FROM node:22-alpine AS production

WORKDIR /app

ENV NODE_ENV=production

COPY --from=runtime-deps /app/package*.json ./
COPY --from=runtime-deps /app/node_modules ./node_modules
COPY --from=build /app/dist ./dist

USER node

EXPOSE 3000

CMD ["node", "dist/main"]
