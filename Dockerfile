FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production
RUN corepack enable
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN corepack pnpm install --frozen-lockfile --prod=false
COPY . .
RUN corepack pnpm test:unit && corepack pnpm test:auth && corepack pnpm run build
ENV PORT=3000
EXPOSE 3000
CMD ["node", "server.mjs"]
