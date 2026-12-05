# 修复：ADR 偏高、大比分 0:0、名单多 1 人、回合末 K/D/A 对齐官方

## 0. 现状与关键证据（只读排查结果）

- `parse_full.py` 的伤害聚合目前是：
  `val = dmg_health` → 按 `attacker_steamid` 累加；ADR = `dmg_player / total_rounds`。
  **没有排除**：自杀、友伤、热身/刀局、同一事件重复计数；也没有对单次 `dmg_health` 做上限保护。
- 前端动态 ADR：`damageEvents` 按回合/时间累加，分母 `roundsElapsed = (round-1) + (t>0.05)`。
  若伤害被多算 ~1.5–1.7 倍，就会出现 174.7 vs 官方 103 这种量级偏差。
- 大比分：已在上一轮改为 `winTeam + teamASide` 累加，但**用户手上的 EXE 是 v1.0.14**（不含该修复），且此前 HTML 脚本版本号一直没更新导致浏览器缓存旧 JS。本版已修版本号 + `no-store`。
- 名单：`players_sorted` 直接来自采样 tick 里出现过的所有 `steamid`，**没有 5 人上限、没有出场率阈值**，教练/观战/替补会被算进来。
- 用户这场的 demo（174Nearl / 博仕 / 15 回合）**当前不在本机** `%LOCALAPPDATA%\CS2DemoAnalyzer\uploads` 里，无法直接复现。

## 1. ADR 修复（`server/parse_full.py`）

1. 伤害事件过滤：
   - `attacker_steamid == victim_steamid` 跳过（自杀）；
   - `attacker_team_num == victim_team_num` 跳过（友伤，官方 ADR 不计）；
   - `is_warmup_period` 已过滤；另排除非正式回合（刀局/热身）——以 `round_end.reason` 判定。
2. 数值保护：`dmg = max(0, min(dmg_health, 100))`，避免溢出/脏值。
3. 分母：`rounds_played` = 实际产生过伤害或击杀的正式回合数（不超过总数），ADR = `damage / rounds_played`。
4. 前端 `damageEvents` 采用同一过滤与上限；动态 ADR 分母改为 `已结束回合 + (当前回合已过 0.05s ? 1 : 0)`，与后端一致。
5. 校验：用 `demoparser2.parse_event('player_hurt')` 独立重算每个玩家伤害，与 `replay.json` 的 `damage` 对比，误差应 < 1%。

## 2. 大比分修复

- 数据层已输出 `rounds[].winner / winTeam / teamASide`、`meta.scoreSchema=2`；
- 前端 `liveScore()` 只累加 `num < current`，当前回合在 `duration-0.15s` 后计入；
- `cache_is_current()` 已强制旧缓存重建；
- 本版修正了 HTML 脚本版本号（原来恒为 v14）+ `Cache-Control: no-store`，避免用户继续跑旧 JS；
- 验收：拖到最后一回合结束，比分必须等于 `teams.T.score : teams.CT.score`。

## 3. 名单修复（严格 10 人）

1. 只保留 `team_num ∈ {2,3}` 的玩家；
2. 出场率过滤：在 `round_freeze_end` 采样中出现 ≥ 50% 回合；
3. 每侧最多 5 人：超出时按出场回合数降序取前 5，其余记入 `meta.excludedPlayers`（便于排查）；
4. 若某侧不足 5 人，用剩余出场最多者补齐（防极端 demo）。

## 4. 回合末 K/D/A 对齐

- 击杀按 `round` + `sec` 归属；助攻修复（当前 assists 只在部分路径累计，需校验 5 秒窗口/伤害来源）；
- 验收：拖到最后一回合 `duration` 处，10 人的 K/D/A 与官方截图逐项比对（用户提供截图/平台数据）。

## 5. 验收（需要用户这场 demo）

| # | 检查 | 期望 |
|---|---|---|
| C1 | `replay.json` 玩家数 | 严格 10，两侧各 5，无教练/观战 |
| C2 | ADR 逐人对比 | 与 demoparser2 独立重算一致（误差 <1%）；与官方 103 同量级 |
| C3 | 比分 | 拖到 R15 结束显示官方比分（如 13:2），R15 中途显示前 14 回合和 |
| C4 | K/D/A | 回合末与官方 100% 一致 |
| C5 | 截图 | 比分 + ADR 面板各一张 |
| C6 | 回归 | 现有 dust2 demo 的 ADR/比分/名单仍正确，0 报错 |

## 6. 风险

| 风险 | 处理 |
|---|---|
| 没有用户这场 demo，无法逐项复现 | 请把 `.dem` 放进 `%LOCALAPPDATA%\CS2DemoAnalyzer\uploads`（或直接拖进应用），我按真实数据验证 |
| 友伤/自杀口径与完美平台不同 | 以官方口径（仅对敌伤害/正式回合）为准，保留 `damageRaw` 便于对照 |
| 5 人上限误杀中途换人 | 按出场率取前 5，超出的记入 `excludedPlayers` 供核对 |
| 旧缓存继续显示旧数据 | 已加 `scoreSchema/frameSchema` 双重校验 + 自动重建 |