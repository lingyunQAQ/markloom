# 构建阶段：安装全仓依赖并编译 @markloom/core / @markloom/server / @markloom/web
FROM node:22-alpine AS builder
WORKDIR /app

RUN corepack enable && corepack prepare pnpm@11.1.3 --activate

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY packages/core/package.json packages/core/tsconfig.json ./packages/core/
COPY packages/server/package.json packages/server/tsconfig.json ./packages/server/
COPY packages/web/package.json packages/web/tsconfig.json ./packages/web/

RUN pnpm install --frozen-lockfile

COPY packages ./packages
RUN pnpm build

# 运行阶段：仅保留运行所需产物与生产依赖
FROM node:22-alpine AS runner
WORKDIR /app

ENV NODE_ENV=production \
    MARKLOOM_HOST=0.0.0.0 \
    MARKLOOM_PORT=3456 \
    MARKLOOM_MODE=local \
    MARKLOOM_WORKSPACES=/data/workspaces

RUN corepack enable && corepack prepare pnpm@11.1.3 --activate

COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY packages/core/package.json ./packages/core/
COPY packages/server/package.json ./packages/server/
COPY packages/web/package.json ./packages/web/

RUN pnpm install --prod --frozen-lockfile

COPY --from=builder /app/packages/core/dist ./packages/core/dist
COPY --from=builder /app/packages/server/dist ./packages/server/dist
COPY --from=builder /app/packages/web/dist ./packages/web/dist
COPY demo-vault ./demo-vault
COPY skills ./skills

RUN mkdir -p /data/workspaces
VOLUME ["/data/workspaces"]

EXPOSE 3456

CMD ["node", "packages/server/dist/cli.js", "serve"]
