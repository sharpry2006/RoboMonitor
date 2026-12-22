# 现状

## 项目概况
RoboMaster Monitor **v1.0.0** · Node 24 零依赖 + 原生 ESM 前端 + node:sqlite（MIT 许可证）。local 模式 127.0.0.1:8787；远程仓库 `origin = https://github.com/sharpry2006/RoboMonitor.git`（已发布 `main` 分支与 `v1.0.0` 标签）。

## 视觉与 5 套可切换艺术风格
- `web/css/skins.css` + `web/js/skin-art.js`（**105 枚独立纯内联 SVG**，全部挂载，107 个唯一 `<defs>` ID，0 重复 ID/外链/内联事件）+ `web/js/appearance.js` + `web/js/theme-init.js` + `web/assets/themes/*.jpg`（4 张本地主视觉）。
- 5 套皮肤：`shinkawa`（锋墨机甲）、`cyberpunk`（赛博霓虹）、`sketch`（手绘手账）、`impasto`（重彩工坊）、`standard`（现代工作台）；支持顶栏 `⋯` 菜单、外观弹窗（含色卡条与徽记预览）、`Ctrl K` 命令面板即时切换。

## 关键架构与安全边界
- 全新本地库默认免登录进入主界面；顶栏 `⋯` 菜单在 `needsSetup` 时提供可选「启用登录保护」（初始化前清理定时器与 `shellReady`）；免登录访问 `#/display` 正常加载引导数据与全局监听。
- 新建车辆不再默认塞 0% 模块，四维 100% 正常自动在编；新建赛季后新会话默认进入 active 当前新赛季。
- 外观背景图（dataURL）严格仅存本机浏览器 `localStorage['rm.appearance.v1']`、永不上传；登录用户的非图片偏好 350ms 防抖同步至 `/api/me/prefs`（`switchSkinQuick` 会取消待触发定时器）；非 admin 切主题仅记录会话覆盖、不调 admin-only 接口。
- 彻底清除硬编码本机路径；`docker-compose.yml` 补传 `RM_AI_TOKEN`；`.dockerignore` 排除 `.vibeboss/`、`.tmp_analog/`、`.vault-check.out`；静态文件支持内存缓存 + gzip + 弱 `ETag`/`304`（含 `Vary: Accept-Encoding`）。

## 文档与验证基线
- `LICENSE`（MIT）、`README.md`、`docs/API.md`、`docs/CONTRACT.md` 已同步为最新实现；保留 `.vibeboss-memory/`。
- `node scripts/check-web.mjs`：**39 JS 模块 / 160 相对导入 / 27 `index.html` 资源**（`app.js` 静态启动图 15 模块 / 428.0 KiB）。
- `node --test`：**271/271 通过**。
- `node scripts/integration-sync.mjs`：**19/19 通过**。
- 后续迭代候选：压缩 `web/assets/themes/*.jpg`（2.33 MB）、刷新 `docs/screenshots/*.png`、同步 `spec/collaboration.md` / `spec/editor-ux.md` 的旧测试基线。
