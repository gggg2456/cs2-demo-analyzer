# CS2 Demo Analyzer

本地网页版 CS2 demo 分析工具：拖一个 `.dem` 进来，得到一个电竞转播风格的复盘页 —— 比分板、左右各 5 张选手卡、
热力图 / 经济账本 / 对枪矩阵 / 选手雷达 / 走位与道具回放，以及基于规则生成的 AI 教练建议（可选接自己的 LLM 润色）。

## 启动

双击 `start.bat`（首次会自动建 `.venv` 并装依赖），浏览器会自动打开 <http://127.0.0.1:8765>。

- **Python 要求 3.11–3.13**：`awpy==2.0.1` 不支持 3.10。`start.bat` 会依次尝试 `py -3.12` / `py -3.11` / `python`，
  仍找不到就报错提示安装。
- 依赖：`flask==3.0.3`、`awpy==2.0.1`、`requests==2.32.3`（见 `server/requirements.txt`）。
- 手动等价命令：
  ```powershell
  .\.venv\Scripts\python.exe server\app.py
  ```

## 用法

1. 上传页拖入 `.dem`，选「职业比赛 / 我的对局」，点「开始解析」（职业 demo 约 7 秒）。
2. 解析完成后自动跳到 `/replay`：
   - **热力图**：位置密度 / 交火点 / 死亡点，可按队伍、选手筛选。
   - **经济账本**：每回合双方买枪类型、装备值、投入、每 $1000 伤害；点表头排序。
   - **对枪矩阵**：T×CT 5×5，红＝T 方占优、蓝＝CT 方占优，点格子看交手明细。
   - **雷达对比**：KPR / ADR / KAST / 首杀率 / 爆头率 / 存活率 六维，两名选手叠加，可导出 PNG。
   - **走位与道具**：选回合播放 2 Hz 轨迹，道具落点列表点击回跳。
   - **AI 分析**：规则引擎给 4 条结论；填自己的 OpenAI 兼容 Key 后走 LLM 润色（8 s 超时自动回退模板）。

## Steam 官匹链接：只识别，不唤起

Valve 的机制下官匹录像必须在 CS2 游戏内下载，浏览器也无法可靠唤起 steam://，所以这个入口只做识别：

- 粘贴 steam://…csgo_download_match CSGO-xxxxx-… → 展示「已识别为 Steam 官匹对局 + 对局 ID」，
  并提示「国服官匹无法通过网页唤起 Steam，请让好友直接发本地 .dem 文件拖进来解析」。
- 不保留任何唤起按钮、不扫描 Steam 录像目录、不发请求（相关前后端代码已移除）。
- 同时提示：玩 5E / 完美 / Faceit 的可以直接粘贴对局网页链接（需平台提供公开下载）。

## 链接输入（上传页）

拖拽框下方可粘贴链接，前端先分类、后端再执行：

| 输入 | 行为 |
|---|---|
| `steam://…csgo_download_match CSGO-xxxxx-…` | **纯前端**：正则提取对局 ID → 显示引导 + 【唤起 Steam 下载】（`location.href = 原链接`）+ 录像路径提示；**不发请求** |
| `.dem` 直链 | 后端流式下载（2 GB 上限、逐块 sha1）→ 校验文件头 `PBDEMS2` → 解析 |
| `.zip` 直链 | 下载 → 取包内**最大的 `.dem`**（防路径穿越、解压上限 4 GB）→ 解析 |
| `.rar` 直链 | 明确拒绝：本机没有 RAR 解压器（7z/UnRAR 均未安装），提示本机解压或改用 zip/dem |
| HLTV 比赛页 | 抓页面源码，提取 `/download/demo/<id>` 或 `.dem/.zip` 直链后走上面流程；要登录则返回可读原因 |
| 5E / 完美 | 直接提示"该平台有登录防盗链限制，请前往网页点击下载后手动拖入" |
| 其它页面 | 尝试找 `.dem/.zip` 直链，找不到给明确提示 |

安全：只接受 http/https；解析域名后拒绝私网/环回/链路本地（本机验收用 `ROUNDLAB_ALLOW_LOCAL=1` 放行）；
拒绝把 `text/html` 当 demo；超限即中断并删除半成品。

## 趣味层：恩怨雷达 / 抽象称号 / 分享海报

- **恩怨情仇**（右侧面板底部）：从 `kills` 算「苦主」（杀你最多）与「提款机」（你杀最多），带趣味文案；
  主角默认取 `myId`（我的对局），pro 模式自动选 KPR 最高的人，也可下拉切换（记忆到 localStorage）。
- **抽象称号**：优先级判定 `人体描边大师 → 闪光弹慈善家 → A 大散步王 → 人形自走炮 → 团队粘合剂 → 稳健型选手`，
  每个称号附带触发依据（KPR / ADR / 存活率 / 道具数）。注：awpy 2.0.1 没有 blinds 表，
  「闪光弹慈善家」用「闪光/回合 ≥1.2 且 KPR <0.7」做代理指标，UI 上标注了"近似判定"。
- **分享海报**：点「分享战报」用 Canvas 画 1080×1920 竖版海报（暗黑渐变 + 地图/比分 + Steam 头像 + ID +
  大字称号 + 六维雷达缩略 + K/D/A·ADR·KAST·首杀 + 苦主/提款机），`toDataURL` 后直接下载。
  无头验收里用 `RL.posterDataURL()` 取图（本机实测 730 KB / 1080×1920）。

## AI 教练：实时局势 + 双语气

- **当前局势卡片**：随「走位」时间轴滑块 / 播放 / 换回合实时刷新（90 ms 节流），只写自己的 DOM。
  规则顺序：首杀（≤8 s）→ 下包倒计时 → 人数差 ≥2 → 1vX 残局 → 经济对比（手枪/经济/强起/满编）→ 兜底局势。
- **语气开关**：`严肃教练` / `毒舌解说`，存在 localStorage。
  - 无 Key：两套本地模板，同一时刻文案不同（验收：`第 10 回合 33s，人数 4:4…` vs `4:4 僵着，谁先手滑谁负责`）。
  - 有 Key（BYOK）：`/api/polish` 按语气换 System Prompt（专业 50 字内 / 阴阳但不人身攻击），
    会话失败或超时自动保留本地文案；滑时间轴时 700 ms 防抖才发请求。
- **不打断回放**：切语气、刷新 AI 都不会改 `currentRound / pathT / frameIndex`（已用 `RL.snapshot()` 断言）。

## 界面布局（70 / 30）

中间区域是左右分栏：**左侧 70% 图表**（热力图 / 经济账本 / 对枪矩阵 / 雷达对比 / 走位与道具），
**右侧 30% 常驻 AI 教练面板**（不再是一个 Tab）。两条硬规则：

- 右侧 AI 面板刷新（重新生成 / LLM 润色 / 打开设置）**只写自己的 DOM**，不触碰左侧任何画布或数据。
- 左侧切 Tab **不重新拉数据、不重置时间**：`state.currentRound / currentFrameIndex / pathT` 是唯一真源，
  切回「走位」时按记住的帧重绘。实测：第 10 回合拖到 21.5s（帧 43）→ 切对枪矩阵 → 切回，仍停在 21.5s / 帧 43。

## 队伍名与队标（自动推断）

- `data/pro_players.json` 里给选手标了 `team`（demo 里只有昵称，靠这张表反查战队）。
- `data/pro_teams.json` 维护 10 支主流队：`name / aliases / color / logo / remote`。
- 后端 `infer_teams()`：按选手昵称投票，**每边 ≥3 票**且两边不同队才判定；结果通过 `teams.T/CT` 注入，
  页面显示队标 + 队色，同时在队名下方标注「推断 N/5 人命中」。推不出就回退 `Terrorists / Counter-Terrorists`。
- 队标接口 `GET /api/logo/<slug>`：`data/logos/<slug>.*` 缓存 → `remote` 远程 URL（带 Referer，4s）→ `assets/teams/<slug>.svg` 本地徽标。
- **想换成真队标**：把 `pro_teams.json` 里对应队伍的 `remote` 填成可用图片地址（HLTV CDN / 官方素材），
  后端取到后会写进 `data/logos/` 缓存；本机实测 `upload.wikimedia.org` TLS 不通、`img-cdn.hltv.org` 裸连 403，
  所以默认发本地 SVG 徽标（不裂图）。

## Steam 头像缓存

- `data/avatar_cache.json`：`{steamid: {url, fetched_at}}`，拿到 Steam 头像 URL 就落盘，**下次直接读缓存，不再请求 Steam**。
- 取头像顺序：`data/avatars/<steamid>.jpg` 文件 → 缓存 URL → Steam 公开 XML（6s 超时 + Referer）→ 404 回退首字母色块。
- `/api/replay/<id>` 返回时会后台预热这 10 个人的头像（best effort），页面打开基本不等待网络。
- 手动绕过缓存：`GET /api/avatar/<steamid>?refresh=1`。
- 本机现状：`steamcommunity.com` 的 SSL 握手被阻断，只有缓存里预置的 `m0NESY` 能出真头像，其余走首字母——这是网络限制，不是逻辑问题。

## 打包与发布（GitHub）

仓库里已带好打包配置：

| 文件 | 作用 |
|---|---|
| `VERSION` | 版本号（当前 `1.0.0`），打包与 Release 都读它 |
| `tools/package_release.py` | 生成 `dist/cs2-demo-analyzer-v<版本>.zip`（含 `start.bat`、`server/`、`frontend/`、`assets/`、`data/pro_*.json`；排除 `.venv`、解析缓存、开发脚本），并打印 sha256 |
| `package.bat` | 双击即打包（自动找 Python） |
| `.github/workflows/release.yml` | push `v*` tag 时在 windows 上打包，并把 zip 附到 GitHub Release，自动带运行说明 |
| `.gitignore` / `.gitattributes` | 只提交源码与两个配置 json；`data/` 下运行产物、`.venv`、`dist/` 一律忽略；`*.bat` 用 CRLF |

```powershell
# 本地打包（等价于 package.bat）
.\.venv\Scripts\python.exe tools\package_release.py
# → dist\cs2-demo-analyzer-v1.0.0.zip  约 0.76 MB / 30 个文件

# 发版：打 tag 推上去即可
git tag v1.0.0 && git push origin v1.0.0
```

发布包里不带任何 demo、缓存、虚拟环境和开发脚本；用户解压后双击 `start.bat`，首次会自建 `.venv` 并安装
`requirements.txt`（含 `polars<2.0` 锁定）。

## 依赖锁定与 Polars 兼容（重要）

`polars 2.x` 不再允许 `Float64` 与 `List(Int64)` 隐式比较，`awpy 2.0.1` 在部分 demo 上会抛
`'is_in' cannot check for Float64 values in List(Int64) data`。两层处理：

1. **锁版本**：`server/requirements.txt` 固定 `polars<2.0`（本机实测 `1.44.2`，满足 awpy 的 `>=1.22.0`）。
2. **代码兜底**：`server/parse_full.py` 里所有跨类型过滤都先
   `pl.col("team_num").cast(pl.Int64, strict=False).is_in([2, 3])`，将来被升级回 2.x 也不会炸。

附带优化：站位采样改用 awpy 持有的 `demo.parser.parse_ticks(..., ticks=[...])`（只解码需要的 tick，
不再全量处理 1.89M 行），职业 demo 冷解析从 ~8.2 s 降到 **~3.3 s**。

## 数据口径

- 解析：awpy 2.0.1（`parse_events` + `parse_ticks`）。这个版本没有 `snapshots/round_economy/stats`，
  回合、经济、选手数据都在 `server/parse_full.py` 里自己聚合。
- 站位轨迹 1 Hz（整场）/ 2 Hz（单回合），坐标为雷达像素（标定来自 `assets/maps/maps.json`）。
- 「投入」= 本回合买到的装备价值（demo 里读不到冻结期余额，装备值是可验证的近似）。
- 「经济效率」= 该方本回合造成的伤害 ÷ 投入（每 $1000 伤害）。
- 选手头像：`data/pro_players.json` 本地照片 → Steam 公开头像（后端代理并缓存）→ 首字母色块，三级回退，绝不裂图。

## 实现说明（两处与初版规格的偏差）

1. **数据不塞 sessionStorage**：整场 replay.json 约 0.7–3 MB，超过 sessionStorage 配额。改为
   `sessionStorage` 只存 `{runId, mode, myId}`，数据走 `GET /api/replay/<runId>` 与 `/round/<n>`。
2. **职业定妆照**：离线环境不内置有版权的选手照片，`pro_players.json` 预留 `photo` 字段；
   没照片时用 Steam 头像，再不行用首字母。

## 目录

```
server/  app.py（Flask + 上传/解析/AI 代理）  parse_full.py（awpy 解析聚合）  requirements.txt
frontend/ index.html  replay.html  style.css  app.js  replay.js
data/    pro_players.json  runs/<id>/（replay.json + round-N.json）  avatars/  uploads/
assets/maps/ 6 张雷达图 + maps.json 标定
start.bat  README.md
```

## 已验证（本机，mirage 职业 demo）

- 解析 21 回合 / 10 名选手 / 133 次击杀 / 449 个道具落点，耗时 6.8 s，replay.json 0.73 MB
- 上传页 → 解析 → 分析页全流程通过；10 张选手卡（10 个首字母头像回退）、热力图 35.6% 覆盖、
  经济表 21 行可排序、对枪矩阵 25 格全部有胜率、雷达图可导出、回合回放可播放、AI 4 条结论
- 浏览器控制台 0 报错