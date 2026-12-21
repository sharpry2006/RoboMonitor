# RoboMaster Monitor · 同步服务镜像（server 模式，不包含 web/ 前端）
# 零 npm 依赖：Node.js 24 内置 node:sqlite 与 fetch，无需 npm install。
FROM node:24-alpine

ENV NODE_ENV=production \
    NODE_OPTIONS=--max-old-space-size=192 \
    RM_MODE=server \
    RM_DATA_DIR=/data \
    PORT=8787 \
    HOST=0.0.0.0 \
    TZ=Asia/Shanghai \
    RM_TZ=Asia/Shanghai

WORKDIR /app

# 只复制运行 server 模式所需文件；web/、tests/、docs/ 不进入镜像。
COPY package.json ./
COPY src ./src

# 数据目录归非 root 用户 node 所有（命名卷首次挂载时继承该属主）。
RUN mkdir -p /data /data/backups && chown -R node:node /data /app

USER node

VOLUME ["/data"]
EXPOSE 8787

# 轻量健康检查：直接调用 Node 内置 fetch 访问 /api/health（无需 curl/wget）。
HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||8787)+'/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "src/server.mjs"]
