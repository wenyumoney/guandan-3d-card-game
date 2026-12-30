# 历史版本 · 掼蛋 3D 卡牌移动端适配记录

> 本文保留旧版机器人时期的界面、测试数据与部署记录。当前茶宠版只在本机修改和测试，尚未部署。请以[本机验收](acceptance-local.md)和[真机检查清单](mobile-device-checklist.md)为准。

## 结论

**QA 结果：pass（虚拟模拟）** — Playwright 移动端模拟 19 项全绿 + 桌面回归 + 生产构建验证通过。

适配了 6 个具体移动端缺陷 + 一次**移动端界面可见改版**，并新增可重复的移动端回归测试。**真实手机上的最终确认需按 `docs/mobile-device-checklist.md` 在华为/苹果真机勾选**——刘海/挖孔安全区数值、iOS Safari 与鸿蒙浏览器的行为、真机性能无法用模拟器完全复现。

## v2 移动端界面可见改版（真机反馈"能玩但看不出变化"后追加）

针对华为手机（兼苹果）做了**看得见的移动端 UI 改版**，区别于桌面：

- `src/ui/Hud.ts`：设置面板新增 **难度 / 画质** 两行（复用 `.diff`/`.qual` class，事件绑定零改动）；新增 `#rotate-hint` 元素
- `src/styles.css`：移动端**顶栏精简**（难度/画质收进设置面板）；底部**大按钮操作台**（主键 min-height 52px、出牌键加大+金色描边发光、次级键 42px）；设置面板触控尺寸；**菜单/大厅移动端全宽大按钮**；**竖屏旋转提示**「横屏体验更佳 ↗」4.5s 淡出；触控反馈打磨
- `src/render/HandView.ts`：移动端**手牌放大**（初始 1.15，经真机反馈"联机模式手牌太大"调低至 **1.08**；含列距/旋转偏移比例调整，桌面不受影响）
- `tests/mobile-adapt.spec.ts`：13→19 项（新增顶栏精简/设置可操作、旋转提示淡出；触控目标出牌键 ≥48px 其余 ≥40px）

**验证：** 19 项移动端测试全绿；build / vitest(143) / test:bot / test:prod 回归全绿；已部署线上。

## v3 AI 3D 形象（用户要求：去网络找 3D Avatar 作为 AI 形象）

三个 AI 对手座位（下家/队友/上家）各加一个 3D 机器人形象，单机人机对局可见，联机真人坐位自动隐藏。

- **模型**：three.js 官方 `RobotExpressive.glb`（CC0 1.0，作者 Tomás Laulhé / Don McCurdy），464KB，放 `public/models/robot-expressive.glb`，运行时 GLTFLoader 异步加载
- **`src/render/AvatarView.ts`（新增）**：克隆 ×3，按座位换主色（金 `#d9a441`/青 `#3f9d7e`/红 `#c25a45`，只改「Main」材质、灰黑关节保留）；`Idle` 3.3s 基准循环 + 每 18–40s 随机手势（Wave/Yes/ThumbsUp 交叉淡入淡出）；站位沿座位方向推到绒面边缘半径 4.0、面向桌心、脚落绒面；`show()/hide()/update(dt)/dispose()`
- **`src/main.ts`**：`startLocal` → `avatars.show()`；`startOnline` → `avatars.hide()`；dev 诊断暴露 `avatars:{visible,loaded}`
- **`server/prod.ts`**：MIME 补 `.glb: model/gltf-binary`
- **`tests/bot-playtest.spec.ts`**：AI 回合超时 15s→25s（SwiftShader 软渲染 + 3 动画形象留余量）；canvas 测试新增断言「GLB 加载成功且人机对局时形象可见」

**验证**：typecheck / build / vitest(143) / test:bot(3，含 avatar 加载断言) / test:mobile(19) / test:prod(1) 全绿；已部署线上，`/models/robot-expressive.glb` 200 + `model/gltf-binary`，新 bundle 含引用。

### v3.1 尺寸测量驱动迭代 + 联机同步修复（用户反馈"联机没机器人、手牌太小"后）

- **联机机器人修复**：服务端对 AI 空座的 `seatPlayers` 发 `{playerId:''}`（非 null），原 `!seatPlayers[s]` 判断永不命中 → 改为 `!sp || !sp.playerId`；新增 `room_update` 重同步（中途加入/重连/换座）。**新增 `tests/online-avatar.spec.ts`**：真实 WS 建房单人开局（AI 补齐空位）→ 断言机器人加载并显示，端到端验证通过
- **手牌/机器人尺寸量化**：新增 `layout` 诊断（手牌/机器人世界 AABB → 屏幕像素 bbox）与 `tests/layout-measure.spec.ts`，用真实屏幕占比驱动调参：
  - 手牌放大 `MOBILE_HAND_SCALE` 1.25→**1.75**、最大展开 `maxSpread` 6.0→**10.4**：手牌整排 **85.6% 屏宽**，单张牌可读高 **99px（23.5% 屏高，含倾角透视）**
  - 机器人身高 `TARGET_HEIGHT` 1.6→**2.4**：侧座 **31% 屏高**、远座 26%，三台可见
  - 两剖面（华为 906×420 / iPhone 844×390）断言全绿

### v3.2 打出牌与整体布局平衡（/loop 迭代，屏幕测量驱动）

新增 `layout` 诊断（手牌单张 `handCard`、打出牌 `played.best/worst`、出牌区 `playedArea` 的真实屏幕像素），`tests/layout-measure.spec.ts` 两阶段测量（发牌完成测满手牌 → 人类出牌后测打出牌/重叠/机器人）：

- **打出牌太小**：测量发现牌面仅 **30px（7% 屏高）** → 缩放 `PLAY_CARD_SCALE` 1.0→**1.9**：近槽 **55px（12.3%）**、远槽 48px（9.1%），可读且与手牌主次分明
- **布局重叠**：出牌槽位半径系数 0.58→**0.35** 向桌心收拢，消除出牌区与手牌垂直重叠（现 **12px 空隙**）
- **测量修正**：平放的牌 AABB 高度=纸片厚度测不到 → 改为投影牌面局部 X/Y 轴（`cardFaceSize`，含 mesh 世界缩放）
- 断言：手牌单张 ≥20% 屏高 & 整排 ≥80% 屏宽；打出牌最大张 ≥12%、最小张 ≥6%；出牌区压手牌 ≤2% 屏高（近槽自家出牌被手牌轻微遮挡属正常视差）；机器人三台可见且侧座 ≥24%
- 回归：vitest(143) / mobile(19) / bot(3) / online-avatar(1) / layout(2) / prod(1) 全绿，已部署

### v3.3 旋转态布局修复 + 测量/剖面扩展（/loop 第二轮）

- **竖屏旋转态手牌压进出牌区**：测量发现 CSS-rotated 下手牌被 `rotY` 上移一张牌高（cy 237 vs 真横屏 333），手牌顶部压进出牌区重叠 **107px**。空间分析：出牌区底(264)与按钮顶(356)仅 92px，放不下 160px 手牌 → **移除 rotY/rotZ 上移**，旋转态与真横屏一致（手牌置底、底部部分藏于按钮后属正常视差）。旋转态重叠降至 3.8px（≤2% 容差）
- **测量改用画布逻辑尺寸**（`canvasSize()`）：CSS-rotated 下 innerWidth/innerHeight 是竖屏(420×906)，画布才是横屏(906×420)——px 换算此前在旋转态全错
- **布局测试扩展至 4 剖面**：华为 906×420 / iPhone 844×390 / **竖屏旋转态 420×906** / **桌面 1280×720**（打出牌 1.9× 桌面可读 88.7px，无回归）
- 回归：vitest(143) / mobile(19) / bot(3) / online-avatar(1) / layout(**4**) / prod(1) 全绿，已部署

### v3.4 布局测试稳定性修复（/loop 第三轮）

- **Flake 根因**：手牌扇形宽取决于**随机发牌牌型**（2 副牌 27 张，同点数堆叠成列 → 列数 11~27 波动），"满手牌 ≥80% 屏宽"断言对列数少（牌对多）的手牌不成立 → 改为以**单张牌高** `handCard.h ≥20% 屏高` 为主指标（稳定 ~23.4%），宽度下限放宽到 55%
- **测量时机**：新增 `HandView.isDealing()`，测试等 `counts[0]===27 && !handDealing`（发牌完成后才同时成立，不依赖捕捉瞬时 dealing=true），SwiftShader 慢渲染下也稳定
- **验证**：布局套件连跑 **5/5 全绿**；vitest(143) / mobile(19) / bot(3) / online-avatar(1) / layout(4) / prod(1) 全绿，已部署

### v3.5 手牌牌面放大（/loop 第四轮，倾斜角腾空间）

- **发现**：手牌卡牌倾角 30°（TILT_X=-0.52）导致牌面透视收缩（cos30°≈0.87）。减小倾角到 20°（-0.35）后手牌组 bbox 从 141px 缩到 116px——**腾出 19px 空隙**
- **腾出的空间换牌面大小**：手牌放大系数 1.75→**2.0**，单张牌面 **98px（23.4%vh）→ 112px（26.7%vh）**，牌更大更清晰；重叠不变（≤2% 容差）
- **验证**：布局套件连跑 3/3 稳定；vitest(143) / mobile(19) / bot(3) / online-avatar(1) / layout(4) / prod(1) 全绿，已部署（`index-BMWTZaOf.js`）

**盲调项（需真机反馈）**：机器人朝向（若背对玩家需绕 Y 转 180°）、站位、三台配色是否好区分；手牌/打出牌大小的最终观感——本机无法显示图片，以真机为准。

---

# 联机"工业级"升级（/loop 任务 f1f5cc28）

## vO1 联机大厅页面（R1，已部署）

- 连接状态徽章（未连接/已连接/重连中脉冲/已断开）+ 创建/加入按钮"连接中…"防重复
- 房间码大号发光显示 + 复制邀请链接 + 进入动画
- 座位状态化：空位/AI/有人/你（你的座位金框+「你」角标+阴影）
- 玩家列表带座位角色、「你」标签高亮；昵称 localStorage 持久化
- 新增 `tests/online-lobby.spec.ts`

## vO2 联机逻辑加固（R2，已部署）

- **修复断线重连**（核心 bug）：① dev 服务器 vite.config.ts 补齐 prod 已有的中局 join_room(availableSeats)/select_seat(game_sync) 逻辑；② `ClientTransport` 后台自动重连后**重新加入房间**（此前只重连 socket 不 rejoin，玩家会"挂在"游戏外）；③ `OnlineSession` 收到中局 room_joined 后**自动 select_seat 接管原座位** → game_sync 恢复
- **重连遮罩 UI**：网络中断时居中遮罩「网络中断 · AI 正在代打 + 转圈」；恢复后「✅ 网络已恢复」
- 新增 `tests/online-reconnect.spec.ts`：forceDrop 断线 → 遮罩出现 → 自动重连+接管 → 恢复，端到端验证
- 回归：vitest(143) / playwright(**29**) / prod(1) 全绿，已部署（index-Dhhh4mo3.js）

## vO3 移动端联机大厅适配（R3，已部署）

- **触控尺寸**：大厅按钮 min-height 44px（Apple 标准）
- **座位网格响应式**：列/行 `minmax(80px, 100px)`，375px 窄屏不再溢出容器
- **容器超高防护**：`max-height: calc(100vh - 24px)` + overflow-y auto，手机横屏超高时滚动而非溢出（实测大厅模式真实高 ~432px > 420px 视口）
- **紧凑横屏媒体查询**：`max-height:560px and landscape` 压缩内边距/字号，但**不缩触控高度**
- 排查结论：Playwright 设备模拟会缩放 getBoundingClientRect（vw 解析 ≠ innerWidth），容器 520px 计算宽度是正确的；测试改用**相对边界 + 计算样式高度**断言（可靠）
- 新增 `tests/online-lobby-mobile.spec.ts`（华为 906×420 / iPhone SE 667×375）
- 回归：vitest(143) / playwright(**31**) / prod(1) 全绿，已部署（index-BkhOHpte.js）

## vO4 AI 机器人"反向手"修复（计划批准后实施）

**问题**：真机反馈"牌桌中间有一对反向机器人手"。解析 GLB 确认：RobotExpressive 绑定姿势两手在身体正前方中轴（Hand 世界 ≈[0,2.37,0]）、掌心朝后（绕 X 轴 180°），且 **Idle 动画 7 通道完全不动手臂/手** → 手冻结在身前。

**修复（`src/render/AvatarView.ts`）**：
- 改用 `SkeletonUtils.clone`（逐实例克隆骨骼，`src.clone` 共享 skeleton 会致蒙皮错位）
- 新增 `reposeArms()`：按模型自身左右轴把肩骨旋转，让臂链从"收在身前"垂到**身体左右两侧下方**（L 手→左、R 手→右）；Idle 无手臂轨迹，矫正不被覆盖
- 调试发现运行时骨名为 `ShoulderL`/`Middle1L`（无点号，GLB 节点名被 three 清洗）
- `layout.hands` 诊断报告手骨（Middle1）世界坐标
- 新增 `tests/avatar-hands.spec.ts`：6 只手、y<腰高垂在两侧、每台左右手垂直分量异号
- 回归：vitest(149) / playwright(**31** incl. avatar-hands) / prod(1) 全绿，已部署（index-CqV6GW1l.js）

## 改动文件

| 文件 | 改动 |
|---|---|
| `src/styles.css` | ① 修复文件末尾 `@media (max-width:768px) and (orientation:portrait)` 缺闭合 `}`；② `:root` 新增 `--safe-left/--safe-right`；③ 旋转块补 `--safe-left:env(safe-area-inset-top)`、`--safe-right:env(safe-area-inset-bottom)` 轴映射；④ 三个移动端断点（768/480/横屏紧凑）的 `top/bottom/left/right` 改回 `calc(px + var(--safe-*))`，不再丢弃安全区；⑤ `.conn-status/.tricklog/.settings` 补 safe 变量（横屏 notch/Home 侧边 inset）；⑥ `-webkit-tap-highlight-color:transparent`、`-webkit-text-size-adjust:100%`、`button{touch-action:manipulation}`；⑦ 字体栈补 `"HarmonyOS Sans SC","PingFang SC"` |
| `src/render/HandView.ts` | 补 `lostpointercapture` / `blur` / `visibilitychange` 监听清拖拽态（来电/切后台防残留），`dispose()` 同步移除 |
| `src/render/textures.ts` | 座位名 Sprite 字体栈补 `PingFang SC`/`HarmonyOS Sans SC`（卡牌面纹理不动） |
| `tests/mobile-adapt.spec.ts`（新增） | 13 项移动端模拟测试：三剖面 CSS 旋转 + safe-area 轴映射 + HUD 不越界 + 触控目标 ≥40px + canvas 像素验证 + 触摸出牌闭环；真横屏 Home 指示条避开 |
| `package.json` | 增加 `test:mobile` 脚本 |
| `docs/mobile-device-checklist.md`（新增） | 华为/苹果真机自测清单 |

## 验证

**Commands:**
- `npm run test` → **143 passed**（vitest 规则引擎）
- `npm run test:bot` → **3 passed**（桌面 bot 完整对局回归）
- `npm run test:mobile` → **13 passed**（移动端模拟，本次新增）
- `npm run test:prod` → **1 passed**（生产构建验证）
- `npm run build` / `npm run typecheck` → 通过

**URL:** http://127.0.0.1:5173（dev）/ http://127.0.0.1:5288（prod preview）

**Controls tested:** 触摸驱动 提示→出牌/过 闭环（每剖面）；画质/难度/静音由既有桌面测试覆盖

**Console/page/network errors:** 无（测试断言 pageerror / console.error 为空）

**Canvas pixel check:** 通过 — 三剖面（iPhone 14 Pro 390×844 / 华为 Mate 60 Pro 类 420×906 / iPhone SE 375×667）canvas 非空且视觉有变化（variance>8, colorBuckets>3）

**Desktop/mobile viewports:** 桌面 1280×720（bot 基线）；移动竖屏 390×844/420×906/375×667（dpr 2-3，CSS 旋转横屏）；真横屏 844×390

**Renderer/performance diagnostics:** DPR 封顶 high=2/medium=1.5/low=1（既有）；未做帧率基线——headless SwiftShader 帧率无意义，性能只在真机测

**Visual test harness:** skipped — 现有 bot/canvas 冒烟 + 移动端像素验证已覆盖本次改动；布局用响应式 DOM 测量断言（非截图基线）。理由：本机无法显示图片，且真实移动端渲染需真机确认

**Physics diagnostics / External asset / Audio:** N/A（无物理引擎；无外部资产；音频未改动）

## Issues

**本次修复的缺陷（6 项）：**
1. `styles.css` 末尾 `@media` 缺闭合 `}`
2. 移动端断点覆盖掉 safe-area（iPhone 横屏底部按钮顶到 Home 指示条）
3. `.conn-status/.tricklog` 未处理横屏 notch 侧边 inset
4. 缺 iOS/WebKit 适配（tap-highlight / text-size-adjust / touch-action）
5. 字体栈无鸿蒙/苹果回退
6. `HandView` 切后台残留拖拽态

**既有问题（非本次引入，未改动）：** `npm run test:all` 的 `playwright test` 用 dev 配置运行 `prod-verify.spec.ts` 必然失败——prod-verify 断言生产钩子不存在，须用 `npm run test:prod`（`playwright.prod.config.ts`，vite preview）。建议后续把 `test:all` 的 playwright 部分改为显式跑 bot+mobile。

## 剩余风险（如实上报）

- **真机未验证**：刘海/Home 实际数值、iOS Safari 忽略 `user-scalable=no`（双指缩放仍可能）、鸿蒙 WebView 字体/横屏策略、真机性能 —— 按 `docs/mobile-device-checklist.md` 在真机勾选
- iOS 不支持 `screen.orientation.lock` → 🔄 按钮在 iOS 隐藏，用户物理横放（既有行为，非缺陷）
- 紧凑横屏触控目标 36px 低于 Apple 44pt 建议（既有设计，未强改）
- 华为剖面为「类」模拟（420×906 非真实鸿蒙设备）

## 台账

**Skill-loading ledger:** Director=active；UI=yes（threejs-game-ui-designer）；QA=yes（threejs-qa-release）；gameplay/AAA-graphics/debug-profile/3D/image/audio generator=not-needed（窄范围 UI 适配，无新玩法/美术/资产创建）

**Reference ledger:** ui-patterns ✓、game-ui-quality ✓、hud-readability ✓、responsive-ui-fit ✓、mobile-input ✓、qa-release-checklists ✓、visual-verification ✓、director/phase-playbook ✓

**Phase ledger:** UI=done（6 缺陷修复 + 13 项模拟验证）；QA/release=done（回归全绿 + 生产构建验证）；gameplay systems=skipped（本次无玩法改动）；aaa graphics=skipped（本次无美术/画面改动）；debug/profile=skipped（本次无渲染/性能改动）；external asset sourcing=not applicable（本次无外部资产）

**External asset sourcing ledger:** not applicable（本次无外部资产）
