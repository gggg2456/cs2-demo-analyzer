# 补推 v1.0.34（music box + 3D 爆点图 + cover thumbs）

## 现状
- 本地提交 `24412b6`，tag `v1.0.34` 已在本地；桌面 `cs2-demo-analyzer-exe-v1.0.34.zip`（169.7 MB）已就绪。
- 新 token `ghp_80vb…FvMG` 已收到；但当前 `api.github.com` 返回 `000`（网络断），git push 报 `schannel InitializeSecurityContext … CRYPT_E_NO_REVOCATION_CHECK 0x80092012`（TLS 会话建立失败，属网络/系统层）。
- 远端 main 仍停在 v1.0.32 的 `da486eb`。

## 步骤
1. 等网络恢复：周期探测 `api.github.com`（GET 200）与 token 校验 `/user`（200）。
2. 网络恢复后：`git push main`（重试 3–5 次，间隔 8s）→ `git push -f v1.0.34`。
3. 轮询 Actions：找 `head_branch == v1.0.34` 的 workflow run，直到 `completed`；确认 `success`（若失败看 step 日志）。
4. 核对 Release：`/releases/tags/v1.0.34` 两个资产（EXE ~170 MB、源码 ~4 MB）`GET 200`，并回报链接。
5. 若 token 失效（401）或网络长时间（>10 分钟）不可达：告知原因，请用户等待/重发 token；桌面包不受影响。

## 验收
| # | 检查 | 期望 |
|---|---|---|
| C1 | `git ls-remote origin refs/heads/main` | 等于 `24412b6` |
| C2 | `git ls-remote origin refs/tags/v1.0.34` | 存在 |
| C3 | Actions run for v1.0.34 | completed/success |
| C4 | Release assets | 2 assets；EXE ≥160 MB；HEAD 200 |

## 风险
| 风险 | 处理 |
|---|---|
| 网络持续不可达 | 重试带退避；必要时用 requests/copy 上传同样内容或等用户 |
| token 已被撤销 | 报 401，请用户重新发 |
| Actions 打包失败 | 读 run 的 step 结论并修（如 build.spec / 依赖）|
| 工作流文件被拒 | 若报 without workflow scope，改 push 代码部分或请用户补 scope |
