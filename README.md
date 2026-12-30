# 掼蛋 · 茶叙

用 TypeScript 和 Three.js 制作的四人掼蛋，支持桌面浏览器与手机横屏。每人 27 张，对家搭档，从 2 打到 A。单机可选三档难度，与三位电脑玩家同桌。联机支持一至四人，空位由电脑补齐。

[进入线上牌桌](https://guandan3d.top/) · [玩法与规则](docs/rules.md) · [邀请朋友同桌](docs/multiplayer.md)

## 在本机开局

在已有支持内置 `node:sqlite` 的 Node.js（例如 22.23.4 或 24.15.0）和项目依赖的环境中，从项目根目录运行 `npm run dev`，打开 [本机牌桌](http://127.0.0.1:5173/)。Vite 同时启动 `ws://127.0.0.1:8787`，无需再单独启动联机服务。

浏览器需要支持 WebGL 2。图形资源不足时游戏会再次尝试关闭抗锯齿并默认降为低画质。如仍不能分配画布，可在原页点「重新检测」。对局中图形上下文中断时，保留页面等待恢复，快捷键暂时停用。启动脚本获取失败可以点「重新加载」，原有邀请链接会保留。茶宠加载失败仍可打牌，在鉴赏页点茶宠名或对局中再选高画质可以重试。

- **鉴赏**　点击封面的兔、鸮、猫或「茶宠鉴赏」，拖动查看背面，点按触发动作，选「近看」查看釉面和金工。「收牌」露出胸前浮雕，「展牌」重新握牌。支持左右方向键与 `Esc`。
- **单机**　选难度，点「开始游戏」。牌型、进还贡、接风和过 A 参照 2022 版《竞技掼蛋竞赛规则（试行）》。具体判定和本桌约定见[游戏规则](docs/rules.md)。
- **联机**　进入「联机对战」建房。在本机另开标签页，输入四位房间码加入，选座后由房主开局。南北一队，东西一队。每端画面中自己都在下方。联机开局后，即使彻底关闭微信页面，也可在同一手机的微信中重新打开首页或同桌邀请，点「回到 … 桌」继续。需要保留该站点的本地存储。服务器支持重启续局，牌局断线保座 10 分钟。主动离桌会取消回座。保座时限与断线恢复见[联机说明](docs/multiplayer.md)。

## 牌桌操作

点按选牌，拖动可连续选中或取消。快速划过多列时会补选路径经过的牌，第一根手指划牌时另一根手指不会改变选区。双击或长按可选同点数，双击已选牌可锁定或解锁。点空白处或「重选」清空选择。「理牌」切换点数和同花顺排列。红桃级牌有多种配法时，出牌前可切换声明。

| 出牌 | 过牌 | 循环提示 | 清空选择 |
| --- | --- | --- | --- |
| `Enter` | 空格 | `H` | `Esc` |

显示「轮到你」时，整手牌已可操作。打开设置时，以上快捷键暂停，按 `Esc` 关闭面板并保留选牌。单机收贡后短暂显示 28 张牌，从亮起的原手牌里点选一张，再按「还贡」。联机默认自动还最小合法牌。新服务器上可在「牌桌设置」中点「联机还贡」切换到「手选」，仅影响自己在本桌之后的收贡。请在 20 秒内确认，超时由服务器代还。还贡也支持 `Esc` 清空选择和 `Enter` 确认。

结算时会显示名次、升级和进贡预告。单机点「下一副」继续，过 A 后点「再开一场」。联机在结算约 5 秒后自动发牌。

「视角」切换正面和侧面观察。高画质会给对局换上精细茶宠与高清阴影，精细模型原始约 4.44 MB，生产入口支持 Brotli 时约 2.15 MB。中画质默认使用轻量模型。低画质会进一步关闭投影贴图和雨滴，保留听雨声。

封面右上角和对局顶栏都可以静音。设置中可分别调整总音量、背景音乐、游戏音效、窗外听雨、画质和动画速度，也可返回主菜单。配乐默认《溪桥夜话》，也可在设置中选择《灯下慢茶》。曲目选择会保存。封面和鉴赏页的「听雨」可开关窗外雨声，默认关闭。耳机下可听到发牌、进贡和还贡的左右方向。音频设备暂时不可用时仍可打牌，后续点击会再次尝试。

在微信内打开后，可点首页「播放音乐」或直接进桌触发播放。没有声音时看一下右上角的静音键和牌桌设置里的总音量、背景音乐音量。如果音量正常仍听不见，在设置顶部点「备用播放」，可随时「切回默认」。微信播放的是由原曲转换的 24 kHz、64 kbps 立体声版本，其他浏览器保留原版。默认方式直接播放当前曲目，遇到播放失败或进度停住时，混音器可用就改用备用解码。后台和静音都会暂停配乐。

## 代码与美术

- [入口](src/main.ts)连接菜单、牌桌与对局。[单机](src/app/GameSession.ts)和[联机](src/app/OnlineSession.ts)共用 [规则](src/core/) 与 [AI](src/ai/)。[联机协议](src/net/protocol.ts)定义消息，[服务端](server/socket.ts)接收消息并交给[房间管理器](server/room.ts)校验。
- [渲染器](src/render/Renderer.ts)管理相机与灯光。[茶室](src/render/Room.ts)和[牌桌](src/render/Table.ts)用网格建模。[牌面纹理](src/render/textures.ts)、[卡牌几何体](src/render/CardMesh.ts)和[手牌交互](src/render/HandView.ts)可分别调整。封面使用实时场景，大厅底图、加载后备图和窗外远景位于 `public/art/`，界面样式见 [teahouse.css](src/teahouse.css)。
- 三只非人类茶宠的高精度源文件为 [guardians.blend](art/guardians.blend)。在 Blender 布局工作区可直接查看顶点配色，文本编辑器的「茶叙 · 建模说明」介绍部件与形态键。Blender 5.2 下用 [build-guardians.py](scripts/build-guardians.py) 和 [guardian_mesh.py](scripts/guardian_mesh.py) 建模、烘焙顶点遮蔽并导出。重建会覆盖源文件、[对局模型](public/models/guardians.glb)和[鉴赏模型](public/models/guardians-detail.glb)，请先另存手工修改。导出需保留 [AvatarView](src/render/AvatarView.ts) 引用的节点、编号、顶点色与眼睑、翼羽形态键。精细模型仅在鉴赏或选择高画质时请求，支持[表面细节](src/render/Finishes.ts)。
- Sound 为本项目制作了[《溪桥夜话》](public/audio/misty-bridge.mp3)与[《灯下慢茶》](public/audio/night-table.mp3)两首配乐、拟音、雨声和结算短乐句。音效已剪辑进[采样文件](public/audio/teahouse-foley.wav)，分成 34 个片段，与[采样索引](src/audio/cues.ts)配套。[分段读取](src/audio/CueStream.ts)让发牌声能在整库解码完成前使用，首次加载直接跟随桌上发牌进度。[混音](src/audio/Foley.ts)负责位置、分层、时机和并发，[播放控制](src/audio/audio.ts)负责静音、总音量、三路音量和前后台切换。游戏直接读取成品，无需运行编辑脚本。若要重新剪辑，[edit-foley.py](scripts/edit-foley.py) 需要本地保留的五份原始音频，另有 [edit-rain.py](scripts/edit-rain.py) 从原始雨声生成[独立的立体声循环](public/audio/rain.mp3)。两份脚本均接收原始 WAV 所在目录，文件名见脚本。原始素材未放进代码仓库。
- [环境光](src/render/TeaLight.ts)来自项目内茶室灯光，缓存为 [teahouse-light.bin](public/art/teahouse-light.bin)。若调整灯光，先在本机启动开发页面，指定环境变量 `CHROMIUM_PATH` 为已有 Chromium 可执行文件地址，在项目根目录运行 `node scripts/bake-tea-light.mjs`。

## 本地构建与验证

以下命令使用已有依赖。浏览器测试使用 [Playwright 配置](playwright.config.ts)指定的本机 Chromium。可以通过环境变量 `CHROMIUM_PATH` 指向已有浏览器，联机测试也可用 `GUANDAN_PEER_BROWSER` 让后两席使用另一个兼容 Chromium 的浏览器。

```powershell
npm run typecheck
.\node_modules\.bin\tsc.cmd --noEmit -p server
.\node_modules\.bin\tsc.cmd --noEmit -p tsconfig.tests.json
node --import tsx scripts/verify-rounds.ts
node --import tsx scripts/verify-rooms.ts
npm run test:all
npm run build
node --import tsx scripts/verify-assets.ts
npm run test:prod
```

`npm run build` 输出到 `dist/`。[打包脚本](scripts/precompress.mjs)用 Node 内置 Brotli 生成脚本、样式和两档茶宠的压缩副本。原文件保留，服务器按浏览器支持情况选择。[资源检查](scripts/verify-assets.ts)随后核对角色关节、材质、音效索引、环境光与成品文件。构建后可用 `npm run preview` 打开[静态预览](http://127.0.0.1:5188/)。验证联机请使用上面的开发入口。

`scripts/verify-rounds.ts` 用固定随机种子连续模拟 500 副，逐副核对 108 张实体牌和结算结果。`scripts/verify-rooms.ts` 在回环地址模拟 16 桌 64 个独立连接，核对四席同步、重连、下一副和退房。`npm run test:prod` 在本机 5288 端口启动生产入口，验证构建结果及同端口 WebSocket 联机，结束后关闭测试服务。

要复测连续操作，请保持本机开发服务运行，将 `CHROMIUM_PATH` 指向已有的 Chromium 可执行文件，执行 `node scripts/verify-performance.mjs`。脚本在两个独立会话中轮流测试 PC 高画质与模拟触屏中画质，记录游戏帧数、音乐循环、拟音与选牌准确性，耗时约 5 分钟。

短时触屏复测使用同一开发服务和浏览器，执行 `node scripts/verify-touch-performance.mjs`。脚本通过 Chromium 开发者协议测试五组视口、画质、安全区与 CPU 速度，实际发送快速横向和纵向手势、反向取消与触摸点选，核对牌的唯一编号、短音释放和三张出牌结果。不同视口仍共用本机显卡。

要在生产入口连续打多副，构建完成后指定同样的浏览器，执行 `node --import tsx scripts/verify-table-stability.mjs 12`。脚本仅在本机临时端口启动服务，四个独立会话通过界面建房入座，领出点提示，跟牌点过，逐副对照四席的收发动作、剩余手牌、名次与下一副。每副结算时输出资源计数与垃圾回收后的 JavaScript 堆占用。浏览器层的对象记录无法换算为显卡实际内存。

具体结果见[本机验收记录](docs/acceptance-local.md)。实体设备的检查项见[手机真机验收清单](docs/mobile-device-checklist.md)。
