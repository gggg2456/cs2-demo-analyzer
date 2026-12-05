# 修复：启动白屏 ERR_CONNECTION_REFUSED + 启动慢

## 目标
1. 后端崩溃可诊断：`app_debug.log`（EXE 同级）记录启动/异常/traceback。
2. 消除竞态：先轮询 `/api/health` 成功再 `create_window`；超时弹原生窗提示日志路径。
3. 降低启动耗时：延迟导入 awpy/polars、精简 PyInstaller excludes、冻结环境关 debug/reloader。
4. 保留并强化 HTML 开场动画（纯本地遮罩，health 就绪后淡出）。

## 步骤
1. `server/app.py`：文件开头配置 logging（冻结→EXE 同级，源码→项目根）；`parse_full` 改懒加载 `parse_demo()`；`app.run` 包 try/except 写日志；全局 errorhandler 记录未捕获异常。
2. `desktop.py`：按序 = 开日志 → 起 Flask 线程 → 轮询健康（20s，150ms 间隔）→ 成功才 create_window；失败 `MessageBoxW` + 日志尾部；`webview.start(debug=False)`；窗口异常回退浏览器。
3. `build.spec`：excludes 增加 `matplotlib/tkinter/IPython/jupyter/notebook/pytest/unittest/PyQt*/PySide*/wx/gtk/docutils/sphinx`；保持 `console=False`。
4. `frontend/index.html` + `app.js`：遮罩先显示（不依赖后端），`/api/health` 200 后淡出；超时显示"后端未就绪，请查看 app_debug.log"。
5. 重建 EXE，实测启动耗时与日志，再打 `v1.0.14` 并放桌面压缩包。

## 验收（可执行）
| # | 命令 | 期望 |
|---|---|---|
| C1 | `python -c "import sys;sys.path.insert(0,'server');import app;print(app.LOG_FILE)"` | 打印日志路径，文件被创建 |
| C2 | 启动 EXE 后 `curl -s -o /dev/null -w "%{http_code}" http://127.0.0.1:8765/api/health` | `200`，且窗口不出现 ERR_CONNECTION_REFUSED |
| C3 | 记录进程启动→健康耗时（PowerShell Stopwatch） | ≤ 6s（目标 2–3s 出界面） |
| C4 | 人为占用 8765 后启动 EXE | EXE 同级出现 `app_debug.log`，含 "flask failed to start"/traceback，弹窗提示 |
| C5 | 打开页面 | `#splash-screen` 先渲染，health 后 `class="splash hide"` |
| C6 | `du -sh dist/CS2DemoAnalyzer` 与上一版对比 | 体积下降或持平 |
| C7 | 控制台/日志无未捕获异常 | `app_debug.log` 无 ERROR 堆栈 |

## 风险
| 风险 | 处理 |
|---|---|
| 端口被占用导致"假启动失败" | 先探测 health，若已有实例直接复用窗口 |
| 排除过多导致运行时缺模块 | 只排除 UI/测试类库，不排除 pandas/scipy/awpy/pywebview |
| 冻结路径只读 | 日志写 EXE 同级，失败时回退 `%LOCALAPPDATA%\CS2DemoAnalyzer` |
| 懒加载让首次解析变慢 | 首次解析多 1–2s，但窗口秒开，可接受 |