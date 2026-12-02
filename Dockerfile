# ---- 构建阶段：安装依赖并产出静态资源 ----
FROM node:22-alpine AS builder
WORKDIR /app

# 优先拷贝依赖清单，利用 Docker 层缓存
COPY package.json package-lock.json* ./
# 使用国内镜像源加速，与开发环境保持一致
RUN npm config set registry https://registry.npmmirror.com && npm ci

# 拷贝源码并构建（含 tsc 类型检查与 vite 打包）
COPY . .
RUN npm run build

# ---- 运行阶段：nginx 托管纯静态 SPA ----
FROM nginx:1.27-alpine AS runner
# SPA 路由回退与静态资源缓存策略
COPY nginx.conf /etc/nginx/conf.d/default.conf
COPY --from=builder /app/dist /usr/share/nginx/html

EXPOSE 80
HEALTHCHECK --interval=30s --timeout=3s CMD wget -qO- http://127.0.0.1/ >/dev/null 2>&1 || exit 1
CMD ["nginx", "-g", "daemon off;"]
