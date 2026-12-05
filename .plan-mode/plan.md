# 删除链接解析 + 上传页战术风重构

## 目标
1. 前端彻底移除「粘贴链接 / Steam 唤起 / 链接解析」入口与相关 JS。
2. 后端删除 `/api/upload-url` 及其下载/解压/HLTV 抓取辅助函数，只保留本地 `.dem` 上传。
3. 上传页改成：居中 Logo + 副标题、两张模式大卡（职业比赛 / 我的对局）、加大拖拽框、宽大「开始解析」按钮、底部一行 `Version 1.0.17 · Powered by awpy`。

## 步骤
1. `frontend/index.html`（**已完成**）：删除 link-row / steam-panel / linkHint / 顶部 bar / 多段 opt-card，改为 hero + mode-cards + drop-card + selfBox + startBtn + progress + footer。
2. `frontend/app.js`：删 `classifyLink / showSteamPanel / submitLink / LINK_HINT / linkBtn / linkInput` 监听与 `state.steamMatch`；模式选择从 radio 改为 `.mode-card` 点击（`state.mode`、`.active`、`#selfBox` 显隐）。
3. `server/app.py`：删除 `/api/upload-url` 路由与 `_prepare_and_parse / _hltv_candidates / _extract_zip_demo / _host_public / _download / BLOCKED_HOSTS`（确认 `_download` 仅被链接流程使用，头像走 `_download_image`）。
4. `frontend/style.css`：新增 hero / 模式卡 / 大拖拽框 / 大按钮 / footer 样式，保持深色 HUD 风格；选中的卡片：职业=亮黄边框、我的对局=亮蓝边框。
5. 验证后打 `v1.0.20`，桌面更新 zip（GitHub 推送视网络/ token 情况）。

## 验收（可执行）
| # | 命令 | 期望 |
|---|---|---|
| C1 | `curl -s http://127.0.0.1:8765/ \| grep -c "linkInput\|steamPanel\|linkBtn"` | `0` |
| C2 | `curl -s -o /dev/null -w "%{http_code}" http://127.0.0.1:8765/api/upload-url` | `404` |
| C3 | 浏览器打开 `/`：`document.querySelectorAll('.mode-card').length` | `2`，点击第二张后 `.active` 切换且 `#selfBox` 显示 |
| C4 | `curl -F "demo=@D:/9206733607593331724_0.dem" http://127.0.0.1:8765/api/upload` | `200` 且返回 `runId`，轮询 job 到 `done` |
| C5 | 控制台报错 | `0` |
| C6 | 页面元素计数：`.drop-card` 1 个、`#startBtn` 文案「开始解析」、footer 文本含 `Version 1.0.17 · Powered by awpy` | 全部成立 |

## 风险
| 风险 | 处理 |
|---|---|
| 删除 `_download` 影响头像抓取 | 先 `grep` 确认引用；头像只用 `_download_image` |
| 旧页面缓存仍显示链接框 | HTML 已加 `no-store`，脚本/样式带版本号 |
| 模式卡片改动导致 `start()` 读不到 mode | 保留 `state.mode` 单一来源，`start()` 里引用 |
| GitHub 推送仍失败（token/网络） | 本地照常出包，Release 待 token 恢复后补 |