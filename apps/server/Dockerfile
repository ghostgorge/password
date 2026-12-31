# 在仓库根目录构建：docker build -f apps/server/Dockerfile -t yuepu .
FROM node:24-alpine AS web
WORKDIR /src
COPY package.json package-lock.json ./
COPY packages/core/package.json packages/core/
COPY apps/web/package.json apps/web/
COPY apps/server/package.json apps/server/
RUN npm ci --ignore-scripts --no-audit --no-fund -w @yuepu/web -w @yuepu/core
COPY packages/core packages/core
COPY apps/web apps/web
RUN npm run build -w @yuepu/web

# 服务端没有第三方运行时依赖，最终镜像里不含 node_modules
FROM node:24-alpine
WORKDIR /app
COPY apps/server/package.json apps/server/
COPY apps/server/src apps/server/src
COPY --from=web /src/apps/web/dist apps/web/dist
RUN mkdir /data && chown node:node /data
USER node
ENV YUEPU_DATA=/data PORT=8787 NODE_ENV=production
VOLUME /data
EXPOSE 8787
HEALTHCHECK CMD wget -qO- http://127.0.0.1:8787/v1/health || exit 1
CMD ["node", "--disable-warning=ExperimentalWarning", "apps/server/src/main.ts"]
