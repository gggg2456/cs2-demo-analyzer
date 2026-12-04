# 任务：真实武器图标（<img> 动态 src）+ 金钱/武器每帧变化修复

## 目标
1. 从开源素材库抓一套 CS2 武器图标（本地化到 `assets/weapons/`），用 `<img>` 动态换 src，CSS 滤镜转白色剪影。
2. 保证 HUD 金钱、武器随帧变化（money/weapon 来自 frameSchema 2 的帧字段；旧缓存必须重建）。
3. 武器显示回退：手持刀/雷时显示主武器，无主武器显示手枪；输出具体武器名。

## 步骤
1. `data/_fetch_weapon_icons.py` 抓图标：元数据 `gcore.jsdelivr.net/gh/ByMykel/CSGO-API@main/public/api/en/base_weapons.json`，
   PNG 走 `gcore.jsdelivr.net/gh/ByMykel/counter-strike-image-tracker@main/<path>` → `assets/weapons/<slug>.png`（约 34 把）。
2. 后端（已改）：`display_weapon()` 回退链、`frameSchema: 2`、`weaponTable`、`cache_is_current()` 旧缓存 409。
3. 前端：`WEAPON_ICON` 映射（显示名→slug），卡片武器位渲染 `<img class="gun-img">`；
   CSS `filter: brightness(0) invert(1)` 出白模 + `drop-shadow`；`onerror` 回退到内联 SVG 剪影。
4. 验证脚本（CDP）：手枪局全员 Glock/USP 图；长枪局 AK/M4/AWP；金钱随时间变；图片 `naturalWidth>0`；截图。
5. 通过后打 `v1.0.10`（本地 EXE + GitHub Release/CI）。

## 验收检查（可执行）
| # | 命令 | 期望 |
|---|---|---|
| C1 | `ls assets/weapons/*.png \| wc -l` | ≥ 30 |
| C2 | reparse 后 `python -c` 读 `round-1.json` 帧行 | `len(row)==10`，money 非常量 |
| C3 | CDP 手枪局 t≈3s | 10 张卡武器名 ∈ {Glock-18, USP-S, P2000} |
| C4 | CDP 长枪局 t≈40s | 出现 AK-47 / M4A4 / M4A1-S / AWP 至少 3 种 |
| C5 | CDP 统计 `img.gun-img.complete && naturalWidth>0` | = 10 |
| C6 | CDP 金钱快照 t=3s vs t=40s | ≥2 人变化 |
| C7 | `console_errors` | 空 |
| C8 | 截图 `data/shots/31-weapon-icons.png`、`32-weapon-zoom.png` | 存在 |

## 风险
- jsDelivr(gcore) 镜像不稳定 → 失败时回退内联 SVG 剪影（已保留），并在报告里说明哪些枪缺图。
- 图片是彩色渲染图 → 用 CSS 滤镜转白模，若某张透明底异常则回退 SVG。
- 旧缓存缺帧字段 → 409 提示重新上传，或删 `data/runs/*` 重建。
- 图像体积（34 张 PNG）→ 单张 ~5–20 KB，总 < 1 MB，可随源码包发布。