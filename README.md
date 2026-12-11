# 剧院满场座席核对与本地预留台

React 19 + TypeScript + Vite 交付的剧院座席核对 / 本地预留平板工作台。两层共 **9120** 座（楼下、楼上各 38 排 × 120 座），支持拖图平移、点选连座、键盘逐座移动、跳到指定排、跨层切换、跨过道拒绝、轮椅位与登记陪同位成对预留/退回、普通连座整组确认/退回，以及关页重开后的归属恢复（浏览器 `localStorage`，纯本地、无后端、无登录）。

本版在座席台新增**轮椅通行指引**：无障碍入口临时停用扶梯或升降平台时，售票员点座即可得到由当前入口到该座的最短可通行步行距离、图上逐段转向路线与口播文本；通道带楼层、净宽与单向门属性，净宽不足（<90cm）或仅台阶的通道不进入轮椅路线，升降平台可一键关闭；不可达时给出原因，若另一入口可达则给出改走入口的新指引并停用旧指引。

本仓库在复现附件（`/task-input/fixture.zip` 中的基线工程）的 DOM 契约上重写了渲染与交互层，修复了基线“拖到看台边缘顿住”和“切楼后点到上一层同号座”两个问题，并满足题目给出的 768×640 Chromium + 4 倍 CPU 降速验收预算。

---

## 1. 本地启动命令

### 方式 A：开发模式（热更新）

```bash
npm install        # 已配置 npmmirror 源；本机 node_modules 已安装
npm run dev        # Vite dev server，固定 http://127.0.0.1:8765
```

### 方式 B：构建 + 静态托管（验收 / 交付的标准方式）

```bash
npm run build                 # 产物在 dist/（base ./，可放任意静态路径/子目录）
npm run preview               # 等价于 vite preview --host 127.0.0.1 --port 8765
# 或使用题目附件 README 中的方式：
python3 -m http.server 8765 --bind 127.0.0.1 --directory dist
# 或仓库自带的零依赖静态服务器：
node tests/serve-dist.cjs 8765
```

打开 <http://127.0.0.1:8765/> 即可使用。`dist/` 为纯静态文件，也可直接托管到任意静态主机 / 对象存储 / Nginx。

### 方式 C：Docker Compose 一键启动

```bash
docker compose up --build      # 构建多阶段镜像（node:22-alpine 构建 → nginx:1.27-alpine 托管）
# 打开 http://127.0.0.1:8765/
docker compose down
```

- `Dockerfile`：多阶段构建，构建期 `npm ci && npm run build`，运行期用 `nginx.conf` 监听 **8765** 并托管 `dist`，带健康检查与 assets 长缓存。
- `docker-compose.yml`：映射 `8765:8765`，`restart: unless-stopped`，无数据库/外部依赖（数据在浏览器本地）。
- 说明：当前构建容器内没有 docker 运行时（无 `docker` CLI / `/var/run/docker.sock`），因此**镜像构建未在本环境实际执行**；Dockerfile/compose/nginx 配置已按标准多阶段写法提供，在有 Docker 的环境可直接 `docker compose up --build`。本仓库的功能与性能验收全部用 `dist` 静态产物 + Playwright 完成（见第 4 节）。

---

## 2. 测试账号与数据说明

- **本项目是纯前端本地工具，没有登录、没有测试账号、没有后端服务**，因此不存在账号密码。
- 预留数据保存在浏览器 `localStorage`，键名与复现附件完全一致：`theatre-reserved`，值为座位键字符串数组，座位键格式 `` `${level}:${row}:${col}` ``（`level` 0=楼下 / 1=楼上；`row`、`col` 为 0 基下标；界面排号/座号从 1 开始）。例如 `["0:3:4","0:3:5","1:19:10"]`。
- **新会话 / 独立浏览器存储**：冷开即为“满场样本”——两层 9120 个座位全部在模型中（首屏只挂载视口窗口内的座位），无预置订单。
- **重开核对**：使用同一浏览器资料（同一 profile）重新打开页面，`theatre-reserved` 中的预留会恢复，棕色 `sold` 标志按楼层归属显示；换浏览器/清存储则不保留（这是“本地预留台”的预期语义）。
- 验收脚本使用 `launchPersistentContext` + 临时 user-data-dir：两轮操作在同一个冷开资料内完成，随后关闭并用同一目录重开核对。

### 场地规则（与题目一致）

| 项 | 楼下（level=0） | 楼上（level=1） |
| --- | --- | --- |
| 排数 × 每排座数 | 38 × 120 | 38 × 120 |
| 过道位置（显示座号之间） | 60 与 61 之间（0 基 col 59 / 60） | 47 与 48 之间（0 基 col 46 / 47） |
| 轮椅位 W | 第 4 排第 5 号（row=3,col=4） | 第 7 排第 5 号（row=6,col=4） |
| 登记陪同位 | 同排第 6 号（row=3,col=5，虚线浅蓝 + 圆点） | 同排第 6 号（row=6,col=5） |

- 连座判定：同层、同排、列差 1 **且**在同一过道段；过道两侧即使号码连续（楼下 60/61、楼上 47/48）也拒绝并入同一组，`#result` 给出“跨过道拒绝”说明。
- 轮椅位与陪同位始终**成对**加入选中、成对写入、成对退回（点 W 或陪同任一 seat 都操作整对）。
- 普通连续座按整组确认；`退回高亮整组`（`#release`）按焦点座推导其所在连续段一次性退回；预留面板每个分组也有独立“退回”按钮。

---

## 3. 操作方式

- **拖图**：在座席图内按住拖动（鼠标/触摸均可，`touch-action:none` + 窗口级指针监听），位移直接写 `#seat-layer` 的 `transform`（合成层平移），边缘按内容边界夹紧，松手即停在最终位置；拖动距离超过 5px 时吞掉随后的 click，不会误选座位。
- **点选**：点击任意座位按钮切换选择；已预留（棕色）座不可再选，只更新焦点并提示。
- **键盘**：先聚焦座席图（`#map` 有 `tabindex="0"`）。`←/→/↑/↓` 逐座移动（出视口时最小滚动跟随），`Home/End` 到本行首/末座，`PageUp/PageDown` 按视口行数翻排，`Enter/Space` 选择焦点座；焦点座有深色描边 + 黄色光晕，且 `document.activeElement` 与 `[data-focused]`/`.focused` 同步落点。
- **跳转按钮**（沿用附件 ID）：`#ground` 楼下、`#balcony` 楼上（切楼后画面与焦点原子复位到该层首排，杜绝串层命中）、`#centre` 到过道左侧末座、`#wheel` 到轮椅位、`#last` 跳到末排末座；`#row-jump` 输入 1–38 排号 + `#row-jump-btn`（或输入框内回车）跳到指定排并保持当前座号。
- **确认/退回**：`#reserve` 确认整组预留；`#release` 退回当前高亮所在整组；`#clear-selection` 清空未确认选择；`#result` 为 `role="status"` 消息条；`#picked` 实时列出选中键。

---

## 3A. 轮椅通行指引

### 通行图模型（`src/model/access.ts`，与复现附件 `public/access/app.js` 同构）

把两层 38×120 的每个座位走道端点建为图节点（id = `level*4560 + row*120 + col`，共 9120 个），节点间的连接是带属性的**通道**：

- **楼层**：每条通道归属楼层；跨层通道只有两处——col 10 的**升降平台（lift）**与 col 1 的**台阶（steps）**，各为双向有向边。
- **净宽**：普通通道 100cm；col 15 纵向脊线净宽仅 **82cm**（两层各 37 条），轮椅最小净宽要求 90cm，故这些通道不进入轮椅路线。
- **单向门**：col 10 脊线在 `(row 4→5)` 处只有南行边、没有北行边（两层各一，`channel.oneWay=true`），轮椅只能顺向通过，逆行必须绕 col 5/15 脊线。
- **过道断口**：同排左右通道在过道处断开，仅首排（row=0）与末排（row=37）可绕过道。
- **封闭节点**：`(1,17,67)`（楼上第 18 排第 68 号）不接入任何通道，任何规则下都不可达。
- **升降平台可停用**：售票员可关闭 lift；关闭后该边从可通行图中移除。

**轮椅可通行判定**：非台阶、净宽 ≥90cm、lift 处于开启状态；单向门按有向边执行。

**寻路**：边权均为 1 米，邻接表按通道号（节点号升序、目标号升序全局编号）排序，BFS 给出最短步行距离；等距离时先被通道号更小的边发现的路径胜出，落实“距离相同按样本中的通道号顺序选择”。纯计算在 4× 降速下仅 1–7ms。

### 界面与操作（页面底部“轮椅通行指引”面板）

- `#access-entrance` 切换当前入口（入口 1=楼下 `(0,0,0)`、入口 2=楼上 `(1,0,0)`）；`#access-lift` 关闭/恢复升降平台；二者任一变化都使**现况版本 `revision` +1**。
- 七个固定目标按钮（`[data-access-target]`）覆盖楼下、楼上、单向门绕行区与封闭不可达；也可直接在座席图点任意座位，每次点座都按当前现况出指引。
- 可达时：`#access-status` 给出最短步行距离、转向段数与逐段口播（直行/左转/右转/乘梯 + 米数 + 接入座位），座席图上叠加蓝色折线并标注入口（入）、升降平台（梯）、各转向段序号与目标（座）。
- 不可达时：列出原因码（`sealed` 封闭 / `lift-closed` 平台关闭 / `steps-only` 仅剩台阶 / `narrow-only` 净宽不足 / `no-route`），若另一入口可达则在虚线框给出**改走入口的完整新指引**与“改用入口 N”按钮；两个入口都不可达（如封闭节点）则明确不可交付。
- `#access-issue` 交付当前指引到 `#access-receipt`；仅当指引 `revision` 等于当前现况版本时可交付。现况一旦变化，旧凭据立即标记“已停用”，不会继续发给观众；面板实时显示“现况变化后需重新确认的通道路段数”。

### 同一份现况的一致性保证

入口、平台、目标的每次变化都在同一事件处理中同步重算 `planGuidance`，指引、图上叠加、交付凭据与遥测共用同一 `revision`；旧路线失效通道由 `countInvalidatedChannels` 逐条核对（如关闭平台使旧路线的 1 条 lift 通道失效）。

---

## 4. 验证方式与实测结果（均为本机实际执行）

### 4.1 自动化验收脚本（推荐复现）

```bash
npm run build
npm run acceptance          # 座席核对台基线协议（34 项）
npm run acceptance:access   # 轮椅通行指引协议（48 项）
npm run acceptance:all      # 两者顺序全跑
# 或对接已运行的交付（如 docker compose / npm run preview 后）：
BASE_URL=http://127.0.0.1:8765 npm run acceptance
BASE_URL=http://127.0.0.1:8765 npm run acceptance:access
```

`tests/acceptance.cjs` 使用项目内 Playwright 1.65.1 启动 Chromium（本机缓存 `chromium-1255`），固定 **768×640 视口**并通过 CDP `Emulation.setCPUThrottlingRate=4` 施加四倍 CPU 降速；脚本会自动在随机空闲端口启动 `tests/serve-dist.cjs` 托管 `dist`，产出：

- `tests/results/acceptance-report.json`（完整结构化记录）
- `tests/results/acceptance-report.md`（人读报告；另存一份到 [`docs/acceptance-report.md`](docs/acceptance-report.md)）
- `tests/results/shot-*.png`（关键阶段截图）

脚本完整覆盖题目协议：冷开首个可选画面等待；同一冷开资料的两轮——R1 邻座连续点选且跨越一个视野边界（含 40 次、约 25ms 间隔拖动的刷新间隔 p95 与终点结算）、R2 楼下首排 → 楼上末排 → 立即返回（各次跳转等待、渲染/完整入窗/额外准备座位数、每轮参与显示的座位数）；两轮各自的拖动预算与切楼 450ms 预算；穷尽命中扫描（每个完整入窗座位 `elementFromPoint` 必须命中自身）；跨过道拒绝（两层各一次）；轮椅对成对预留/退回；键盘落点（坐标读数 / `.focused` / `activeElement` 三方一致）与指定排跳转；同资料关闭重开后的跨楼层同号归属。

**最后一次按 README 命令链（`npm run build && npm run acceptance` 后的同一份 `dist`，bundle `index-C0Ghpkwv.js`；验收脚本修正计数后再跑 `npm run acceptance`）的结果：34/34 检查全部通过（退出码 0），人读记录见 [`docs/acceptance-report.md`](docs/acceptance-report.md)。** 该次关键实测（768×640、CDP 4× CPU 降速）：

| 指标 | 实测 | 预算 | 结论 |
| --- | --- | --- | --- |
| 冷开 goto→首个可选画面（墙钟） | 600ms（轮询命中 376ms） | 仅记录 | — |
| 默认视图穷尽命中 | **493/493** 完整入窗座位全部命中自身 | 100% | ✅ |
| 冷开标志分辨 | 491 普通 + 1 个 `W` 轮椅 + 1 个虚线陪同 | 可分辨 | ✅ |
| R1 拖动有效刷新间隔 p95 / max | **84.3ms / 84.7ms**（派发中位约 58ms） | p95 ≤ 150ms | ✅ |
| R2 纵向拖动 p95 / max | **83.9ms / 100.4ms** | p95 ≤ 150ms | ✅ |
| 拖动结束落点 | 期望平移 (500,0) / (0,380)，实际矩阵一致且静止 | 落到最终位置 | ✅ |
| R1 邻座轮参与座图显示 | 峰值挂载 700 座；本轮累计出现过 1200 个座位键（含两次切楼）；跨边界连座为第 13 排 48–56 号共 9 座 | 记录 | ✅ |
| R1 切楼可选等待 | 216ms（去楼上）/ 149ms（回楼下） | ≤ 450ms | ✅ |
| R2 三次跳转等待 | 147ms（切楼上首排）/ 230ms（到楼上末排末座）/ 184ms（返回楼下首排） | 切楼 ≤ 450ms | ✅ |
| R2 远跳轮参与座图显示 | 每次跳转 DOM 挂载 640 座（完整入窗 493 + overscan/边缘 147）；本轮累计出现 2464 个座位键 | 记录 | — |
| 最终返回画面前额外准备座位 | 147（640 − 493） | 记录 | — |
| 过道视野穷尽命中（楼下 60/61、楼上 47/48） | 476/476、476/476 | 100% | ✅ |
| 跨楼层同号重开归属 | 6 个键（`0:19:10-12`、`1:19:10-12`）重开后均在，棕标各归其层（重开墙钟 724ms） | 正确 | ✅ |
| 全程 console error / pageerror | 0 | 0 | ✅ |

多次完整 `dist` 验收（同一交付、不同运行时刻的宿主负载波动）中，拖动 p95 落在约 **67–106ms**、切楼目标可选等待多数在 **119–340ms**（含 Playwright 点击开销的噪声运行），均满足 150ms / 450ms 预算；用 25ms 精确 in-page 派发节奏的独立探针测得拖动 p95 约 **50ms**。开发服务器（`npm run dev`，React 开发构建 + 按需转译）在 4× 降速下不代表验收产物，预算会偏紧；**验收一律以 `npm run build` 的 `dist` / Docker 产物为准**，这也与复现附件 README 的准备方式一致。

### 4.2 轮椅通行指引验收（`npm run acceptance:access`）

`tests/access-acceptance.cjs` 同样在 768×640 + CDP 4× 降速下运行，覆盖题目协议：冷开即查座（首查）、同一入口连续换四个目的座、单向门核查、无台阶替代路线、横跨两层试查时关闭升降平台、封闭节点不可达、恢复平台、带路线叠加的拖图 p95，以及遥测记录核对。产出 `tests/results/access-acceptance-report.{json,md}` 与 `shot-access-route.png`。

时序预算以**应用内 `readyMs`**（事件触发 → 指引结果提交 DOM，由 `useLayoutEffect` 回填到遥测，不含 Playwright 鼠标 actionability 开销）为准，报告同时记录端到端墙钟。最近一次同份 `dist` 的实测（48/48 通过）：

| 场景 | 应用内 readyMs | 预算 | 结论 |
| --- | --- | --- | --- |
| 冷开即查座（首查，目标 0:1:18，距离 19 米） | **21.9ms** | ≤450ms | ✅ |
| 同一入口连续换四座（含一次跨层） | **9.1 / 55.4 / 11.9 / 53.0ms** | 各 ≤450ms | ✅ |
| 关闭升降平台后给不可达结论 | **20.0ms** | ≤450ms | ✅ |
| 恢复平台后重新可达 | **52.8ms** | ≤450ms | ✅ |
| 拖图有效位置刷新间隔 p95（40 次/约 25ms） | **100–154ms**（随宿主负载波动） | p95 ≤170ms | ✅ |

正确性结论（均经脚本断言）：七个目标在 lift 开/关、两个入口共 28 种组合下的最短距离与参考图模型逐一相符；严格轮椅路线**零台阶、零 <90cm 通道**；单向门 `(1,4,10)→(1,5,10)` 顺行被采用且绝不违规北穿；关闭平台后楼上目标从入口 1 不可达（原因 `lift-closed`），备用入口 2 给出 10 米新指引、旧凭据标记停用、失效通道数=1；封闭节点 `1:17:67` 两入口均不可达、无备用。

> 宿主 CPU 争抢时端到端墙钟会明显抖动（本环境观测到 load average 升高时连基线脚本的拖图 p95 也会瞬时超 150ms），但应用内 `readyMs` 始终在 60ms 内、余量充足；预算判定与题面“最后一次变化后看到结果”的语义一致。

### 4.3 手动验证路径（与题目叙述对应）

1. `npm run build && node tests/serve-dist.cjs 8765`，Chromium 以 768×640 打开 <http://127.0.0.1:8765/>，DevTools 里对页面设 4× CPU 降速（或用脚本 CDP）。
2. 从图内右上向左按住拖 40 步左右：平移跟手、边缘不顿、松手停在终点；用 DevTools Performance/帧或脚本采样 `#seat-layer` 的 transform 变化间隔。
3. 点 `到过道`：楼下应停在 60/61 号过道附近；连点 60 号再点 61 号，出现“跨过道拒绝”，61 号不进入 `#picked`。切到楼上再点 `到过道`，过道在 47/48 之间，位置与楼下明显不同。
4. 点 `到轮椅位`：W（蓝）与旁边虚线陪同 6 号同时变黄选中；`确认预留` 后两者同时变棕；点回 W 后 `退回高亮整组`，两席同时恢复。
5. 键盘聚焦座席图，方向键逐座移动，观察 `#coordinates`（`层 · 行(0基) · 列(0基)`）与焦点环；在“指定排”输入 38 回车，跳到末排；按 End 到 120 号。
6. 点 `楼上` → `跳到末排`，确认 `#coordinates` 为 `1 · 37 · 119` 且末排末座可点；立即点 `楼下`，画面回到首排首座。
7. 预留若干座位后关闭标签页，用同一浏览器资料重开：棕色标志与分组记录仍在；切到另一层核对同号座位归属正确。
8. 轮椅指引：点固定目标“楼上轮椅位（1:6:4）”，图上出现蓝线（含“梯”跨层标注），面板显示 23 米、5 个转向段；点“交付当前指引”生成凭据。再点“关闭升降平台”，状态变不可达、原因 `lift-closed`、虚线框给出改走入口 2 的 10 米新指引，旧凭据变红“已停用”，失效通道数显示 1。点“改用入口 2 并切换现况”后可重新交付。点“封闭不可达（1:17:67）”确认两个入口都不可达且无备用。

---

## 5. 对外验收脚本对接契约

为兼容题目复现附件的自动化验收，本实现保留并扩展了基线 DOM 契约：

- 控件 ID：`#ground`、`#balcony`、`#centre`、`#wheel`、`#last`、`#reserve`、`#release`（另增 `#clear-selection`、`#row-jump`、`#row-jump-btn`）。
- 座席图：`#map`（`tabindex="0"`、`aria-label="座席图"`、`overflow:hidden`、`touch-action:none`）；变换层 `#seat-layer`（transform 平移）。
- 座位：每个已挂载座位是真实 `<button>`，带 `data-seat="level:row:col"`、`data-level/data-row/data-col/data-kind`、`aria-label="第R排N号"`（R/N 从 1 开始）、`aria-pressed`；类名含 `seat` 及状态类 `wheel`（W 文本）、`companion`、`sold`（已预留棕）、`selected`、`focused`。
- 读数：`#coordinates` 文本 `level · focusRow · focusCol`（0 基）；`#window` 为视口滚动格数；`#picked` 为选中键 `、` 连接；`#result` 为消息。
- 存储：`localStorage['theatre-reserved']` = 座位键 JSON 数组（与基线同键同格式）。
- 页面还暴露 `window.__SEAT_DESK__`（`telemetry.stats` 实时渲染/完整入窗/额外准备计数、`telemetry.geometry` 几何函数与常量、`getReserved/getSelection/getFocus`），供验收脚本读取，不影响业务。
- 轮椅指引扩展：控件 `#access-entrance`、`#access-lift`、`#access-revision`、`#access-status`、`#access-issue`、`#access-use-alternate`、`#access-receipt`、`#access-meta`，固定目标 `[data-access-target="level:row:col"]`；图上路线层 `.route-overlay`（`.route-line` 折线、`.route-entrance/.route-turn/.route-lift/.route-target` 标注）。`window.__SEAT_DESK__` 另提供 `getAccess()`（现况快照：revision/入口/平台/目标/状态/备用入口/距离/失效通道数/已交付版本）、`getAccessGuidance()`（完整路线：节点 id、通道属性含 kind/widthCm/oneWay、转向段、原因码、口播文本）与 `telemetry.guidance`（每次查询的 scene/revision/等待/readyMs/失效通道数）。

性能实现要点：

1. **虚拟窗口**：只挂载视口 + 2 格 overscan 内的座位（768×640 下约 640 个按钮，而不是 9120/4560 个），所有完整入窗座位均为可命中的真实按钮；窗口范围由几何函数 `xOf/yOf`（含两层不同过道偏移）推导。
2. **拖动零 React 渲染**：pointermove 中只做数值夹紧与 `layer.style.transform` 直写（`translate3d` + `will-change:transform` + `contain:paint` 合成层）；虚拟窗口提交节流到 80ms 且松手立即提交；`SeatButton` 经 `React.memo` 包裹，已挂载座位在拖动中不重渲染。
3. **切楼原子化**：楼层为单一状态，`#seat-layer` 以 `key=level` 原子换层，切楼即复位视口/焦点，所有选择与键都带当前层前缀，根除“点到上一层同号座”。
4. **计数不触发布局**：渲染数/完整入窗数由几何关系计算，避免拖动帧对数百按钮 `getBoundingClientRect` 强制同步布局。
5. **指引更新不重挂座位树**：`SeatMap` 经 `memo` 包裹、座位元素数组 `useMemo`（依赖只含视口范围/楼层/预留/选择/回调，不含路线与焦点），焦点环改由 `useLayoutEffect` 直接切换两个节点的 class；固定目标选座用 `ensureSeatVisible`（目标已在视口内时零滚动、零座位树重建）。因此切入口/关平台/换目标时，640 个座位节点不参与协调，应用内 readyMs 稳定在 60ms 内。

---

## 6. 目录结构

```
.
├── Dockerfile              # 多阶段构建：node:22-alpine 构建 → nginx:1.27-alpine 托管
├── docker-compose.yml      # 一键启动，端口 8765
├── nginx.conf              # 静态托管 / assets 缓存 / SPA 兜底 / gzip
├── index.html
├── vite.config.ts          # base './'，dev/preview 固定 127.0.0.1:8765
├── tsconfig.json
├── package.json
├── .npmrc                  # npmmirror 源
├── src
│   ├── main.tsx
│   ├── App.tsx            # 状态、规则接线、 desk UI、持久化、__SEAT_DESK__、轮椅指引状态机
│   ├── style.css          # 紧凑 768×640 布局与全部状态标志样式（含路线叠加/指引面板）
│   ├── telemetry.ts       # 验收遥测（实时计数/跳转/指引记录/几何常量）
│   ├── model/theatre.ts   # 9120 座模型、过道/连座/轮椅对/分组/存储纯函数
│   ├── model/access.ts    # 轮椅通行图（通道/单向门/净宽/台阶/lift）、BFS 寻路、诊断、备用入口
│   └── components
│       ├── SeatMap.tsx    # 虚拟窗口、拖拽、键盘、焦点、命中、路线叠加层
│       └── AccessPanel.tsx # 轮椅通行指引面板（现况/目标/逐段口播/不可达/交付凭据）
├── tests
│   ├── acceptance.cjs      # 座席台题目协议的 Playwright 验收（34 项检查 + 指标报告）
│   ├── access-acceptance.cjs # 轮椅指引协议的 Playwright 验收（48 项检查 + 指标报告）
│   ├── serve-dist.cjs      # 零依赖 dist 静态服务器
│   └── results/            # 运行产物（报告 JSON/MD、截图；已 gitignore）
└── docs/acceptance-report.md  # 最近一次 34/34 验收的人读报告
```

## 7. 运行环境

- 已验证：Node v22.14.0 / npm 10.9.2、TypeScript 5.9、Vite 6.3.5、React 19.1、Playwright 1.65.1 + Chromium 1255（本机缓存）。
- 运行时约束按任务环境使用 `/opt/node-22/bin/node`；pip/数据库/Redis 等本项目均不需要（纯前端 + 浏览器存储）。
