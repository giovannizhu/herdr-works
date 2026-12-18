<p align="center">
  <picture>
    <source media="(prefers-color-scheme: light)" srcset="docs/media/hero-light.png">
    <img src="docs/media/hero-dark.png" alt="herdr-works 的主布局 Arbor：左侧按文件夹、仓库和分支把 agent 与终端归成一棵树，中间是正在干活的编码 agent，前方浮着一个 Peek 窗口，正在请求允许执行 npm publish --dry-run。" width="100%">
  </picture>
</p>

<h1 align="center">herdr-works</h1>

<p align="center">
  <a href="https://herdr.dev">Herdr</a> 的布局与 mod 合集，为日常使用而做，代码写给人读。<br>
  每件作品都能独立安装，纯 JavaScript 原生 GPUI 渲染，会执行的每条命令都事先写明。
</p>

<p align="center">
  <a href="README.md">English</a> · <b>简体中文</b>
</p>

<p align="center">
  <a href="#作品">作品</a> ·
  <a href="#arbor">Arbor</a> ·
  <a href="#配套与独立作品">更多作品</a> ·
  <a href="#安装">安装</a> ·
  <a href="#每件作品怎么做">怎么做</a> ·
  <a href="LICENSE">MIT</a>
</p>

---

## 作品

| 作品 | 类型 | 做什么 |
| :--- | :--- | :--- |
| [**Arbor**](arbor/RECIPE.md) | 布局、5 个 mod、建议快捷键 | 面向多机、多编码 agent 的统一工作区：按目录和 worktree 归档的树、待办队列、跨项目 Focus Dock、直读对话记录的 Peek 窗口、可自由拼装的 Canopy 状态栏、可扩展设置页，以及一键 resume。 |
| [**Arbor Peek**](arbor-peek/RECIPE.md) | 独立 mod（`arbor-toast`） | 将 Arbor 的会话通知、可直接批复的 Peek 窗口和静音桌面通知单独打包，适用于任意 Herdr 布局。 |
| [**Arbor Canopy**](arbor-canopy/RECIPE.md) | 独立 mod（`arbor-pane`、`arbor-status`） | 将 Arbor 的 18 项可组合面板标题栏与底栏、共享遥测、可选账号用量以及独立栏位编排器打包给任意 Herdr 布局使用。 |
| [**Account Manager**](account-manager/RECIPE.md) | Mod + Go 可执行程序 | 在本机与远程主机间切换相互隔离的 Claude Code 和 Antigravity（`agy`）账号，不改动 `~/.claude` 或 `~/.gemini/antigravity-cli`；支持对比额度快照、路由新会话、按原账号重启 Arbor 会话。附带 `herdr-accounts`。 |
| [**Agy Auto Resume**](agy-auto-resume/RECIPE.md) | Mod + Go 后台守护进程 | 通过原生 Stop Hook 监听本机和远程主机上的 Antigravity（`agy`）会话，在额度或限流窗口重置后自动发送 `continue`，即使合盖休眠或关掉 Herdr 也能续跑。附带 `herdr-agy-resume`。 |
| [**Status Bar Editor**](status-bar-editor/RECIPE.md) | 独立工作台 mod | 可视化拖拽编排 Claude Code、Antigravity、Codex 和 Pi 的全局终端状态栏，支持拖拽缩放实时 ANSI 预览、应用前 Diff 确认、按主机备份与共享快照，覆盖本机与远程 SSH 主机。 |
| [**Translate**](translate/RECIPE.md) | 悬浮 mod、建议快捷键 | 贴在当前聚焦终端上的逐行翻译放大镜：按你的语言显示 agent 的英文说明，代码、Diff 和路径原样透出；支持用母语回复并自动译成英文，以及原地批复权限菜单，使用你自己的 Google Cloud 凭据。 |
| [**Voice**](voice/RECIPE.md) | 悬浮与设置 mod、建议快捷键 | macOS 本机离线语音听写，直接输入编码 agent 输入框：基于本机 `whisper.cpp` 实时预览，停顿即粘贴成段、不按回车且不污染剪贴板历史，内置一键安装与三档模型管理。 |

每件作品都在自己的文件夹里，各自独立安装。带 Arbor 设置扩展标签的作品（`Account Manager`、`Agy Auto Resume`、`Status Bar Editor` 和 `Voice`）在安装 Arbor 后会自动嵌入 **Arbor 设置**。

## Arbor

**同时跑一堆编码 agent 时，保持清醒的工作区。**

三台机器上开着十个 agent，平铺标签栏很快变成噪音，上下文也散落在不同的列表里。Arbor 用五个彼此配合的 mod 替换 Herdr 的侧边栏、标签栏、面板标题栏、底栏和通知：所有表面共用同一套“代码在哪、哪个 agent 在等你”的状态模型。

| 开多了之后会乱在哪里 | Arbor 怎么解决 |
| :--- | :--- |
| Space 和 Agent 分在两个列表里，关掉最后一个终端项目就消失 | **一棵空间目录树**（`机器 › 文件夹 › 仓库 › 分支 › 会话`），终端全关后项目转为零后台进程的休眠工作区，保留位置和完整历史。 |
| 在多个仓库的任务之间来回切换，每次都要在目录里翻找 | **顶部独立 Focus Dock** 只放你置顶的项和跨仓库、跨机器访问过的标签，配 `< >` 前进后退、一键回上一个会话和 MRU 切换器。 |
| 想看被卡住的 agent 问了什么，要么切走打断思路，要么盯一个挤变形的小终端弹窗 | **直读对话记录的 Peek 窗口**只抽出你上一句提示、带数字快捷键的权限选项（`1–9`、`Enter`、`Esc`）或 Markdown 回复，下面直接接输入框回复。 |
| 各个状态栏、角标、通知各用各的颜色，满屏都在抢注意力 | **四种统一状态**（`待处理`、`运行中`、`已完成`、`空闲`）处处长得一样；颜色只留给注意力和每个 Git 仓库专属的项目强调色。 |
| 多个面板重复跑硬件探针，或者默认后台偷偷读凭据发请求 | **Canopy** 用一个进程内共享的 Telemetry Hub 驱动 18 个可组合信息块：没放上去的不跑探针，窗口隐藏即暂停，账号用量默认关闭（零网络请求）。 |
| 手滑关掉正在干活的 agent，或者改好的会话名重启就没了 | **两步 `End?` 防误关**保护所有活跃 agent，归档前列出仍在运行的会话，`Restart agent` 原地重启恢复，重命名同时写进主机和 agent 历史。 |

### 左边是空间目录树，顶上是 Focus Dock

Arbor 把**代码住在哪**（左侧目录树，永远按真实目录和 Git 结构固定位置）和**手上正在忙什么**（顶部 Focus Dock，跨目录、跨机器跟着你的当前工作集走）拆开。

- **真实目录与 worktree 层级。** 本机和每台远程主机上的会话都归档在 `机器 › 文件夹 › 仓库 › 分支` 之下。关联的 Git worktree 自动挂到主仓库下面，不再按物理路径散开；只有一个子目录的长路径会折成一行（比如 `~/work/platform/`）。
- **零进程开销的休眠工作区。** 一个仓库里的终端全关后，它会变暗留在树里，不留任何后台进程，点一下就能重开 agent 或恢复历史对话。归档只会从树里藏起工作区，不碰磁盘上的任何文件。
- **分屏和子终端原地可见。** 多面板会话默认展开，每个分屏面板都可以单独聚焦、重命名或拆出；agent 在后台拉起的子终端嵌套在启动它的面板下面。
- **单行或多行 Focus Dock。** 置顶的项目、分支或会话排在左侧（在目录树里也会升到各自父级顶部，不离开原位置）；访问过的标签留在右侧直到你手动关掉，而且关标签不会停掉会话。支持滚轮平移单行模式，也支持自动铺满宽度的多行模式（最多 3 行）。多面板标签会显示每个面板的状态点（`● ● ●`），悬停卡片还能直接跳到或拆出其中任意一个分屏。
- **跨机器快速移动。** 浏览器式 `< >` 前进后退历史、一键切回上一个会话、MRU 切换器、把 `待处理` 排在最前的 **Quick Switcher**，以及可以浏览和新建本地或远程目录的 **Folder Navigator**。
- **窄条模式或彻底隐藏侧栏。** 拖窄到 `160 px` 以下会收成一列按项目色条分组的一键按钮，状态点照样可见；也可以在 Herdr 原生 `Settings > Look` 里设为点击隐藏，顶部 Focus Dock 会自动留一个恢复按钮。

<p align="center">
  <img src="docs/media/quick-switcher.png" alt="Arbor 的空间目录树与顶部 Focus Dock 之上打开 Quick Switcher 弹窗：将待处理的 agent 排在工作区与会话之上，旁边即可切换到 Folder Navigator 浏览目录。" width="100%">
</p>

### 注意力模型与 Peek 窗口

- **一套状态语言贯通全部界面。** `待处理`、`运行中`、`已完成`、`空闲` 在目录树、收件箱、窄条、Focus Dock、面板标题栏、状态栏、应用内通知以及 macOS Dock 角标和窗口标题里完全一致。常规界面保持中性，真正需要你处理的事一眼就看得出。
- **支持“标为已读”的收件箱，以及无条目时自动隐藏的待办队列（To-Do）。** 树顶可选的收件箱把等你处理的 agent（附带它问了什么）排在上面，你没看时跑完的排在下面；把某一项标为已读后，它会同时从收件箱和所有计数里消失，直到状态再次变化。一旁正交的 **To-Do** 队列让你通过右键菜单或拖拽把需要跟进的会话记下来（支持树、Focus Dock 和窄条），清空后自动隐藏，并在 agent 状态推进或关闭时自动移出。
- **应用内通知与静音系统通知。** 角落堆叠的通知卡片支持点击跳转、悬停暂停倒计时和一键 Peek。当 Herdr 窗口不在前台时，高优先级事件还会静音镜像到 macOS 通知中心（装了 `terminal-notifier` 时支持点击直跳对应会话，未安装时零依赖回退到 `osascript`）以及 Windows / WSL 操作中心，把提示音完全留给 Herdr 原生的 `Settings > Alerts`，避免重复响铃。可在设置里开关并一键测试。
- **直读对话记录的 Peek 窗口。** Arbor 不把整套全屏 TUI 硬塞进缩小的弹窗，而是直接读取 agent 自己的对话记录（Claude Code JSONL、Codex rollout、Antigravity 对话日志，其余程序回退到清理后的屏幕末尾），只呈现做决定真正需要的内容：你的上一句提示、当前执行的工具或权限菜单，或者可选中的 Markdown 最终回复。按 `1–9`、`Enter`、`Esc` 直接批复，或者在底部输入框打字指示下一步，完全不用切出当前工作区。可以同时浮着多个 Peek 窗口，选项增多时自动调高不遮挡，打开期间自动抑制同一终端的重复通知，终端结束时自动关闭。无界面的后台子终端也能在 Peek 里打开，并一键提升为独立会话。

<p align="center">
  <img src="arbor/docs/media/peek.gif" alt="另一个工作区里的 agent 请求权限。角落弹出一条通知，Peek 在浮动小窗里打开这个 agent 的提问，选择 Yes 后 agent 继续工作，你不用离开当前会话。" width="100%">
</p>

### 恢复、重命名、原地重启与拖拽排布

- **按工作区查看会话历史。** 右键任意活跃或休眠工作区，就能看到它过去的 Claude Code、Codex 和 Antigravity 对话，带分支和时间；点一下就在同一目录执行 `claude --resume`、`codex resume` 或 `agy --resume`。
- **原地重启 agent（支持账号归属）。** 会话右键菜单里的 `Restart agent` 会向卡住或刚升级的 agent 发送 `SIGTERM`，再在同一个 shell 里自动续接原对话，标签、分屏布局、置顶状态和名称全都保留。如果该主机上安装了 [Account Manager](account-manager/RECIPE.md)，Claude Code 会话即使在切换活跃账号后也会按原本归属的账号重启，并可通过 `Restart with account ▸` 改用其他账号重启。
- **改过的名字处处生效。** 双击任意会话、分屏面板或历史记录即可重命名。名字保存在运行 agent 的主机上（连到同一台 `herdr-core` 的每个 Herdr 窗口都能同步看到），对话 ID 明确时还会回写进 agent 自己的历史存储，`--resume` 选择器里也能直接看到。
- **跨区域拖拽排布面板。** 从 Focus Dock、目录树或任意面板标题栏拖出会话或分屏：放到面板四条边上就按方向分屏，放到中间就切换或互换，拖到置顶区按精确位置置顶，或者拖到侧栏和 Focus Dock 把分屏拆成独立会话。按 Escape 或右键取消。每个面板标题栏都带针对当前工作区的 **+ New** 快速启动，以及向右/向下分屏、放大和关闭按钮。
- **活跃 agent 防误操作保护。** 在侧栏或面板标题栏点击正在 `运行中` 或 `待处理` 的行上的 `×` 时，会先展开内联两步确认 `End?` 而不是一下杀掉；归档包含活跃 agent 的工作区时，会弹窗列出所有正在运行或等待处理的会话，确认后才会关闭。

<p align="center">
  <img src="docs/media/drag-split.png" alt="从顶部 Focus Dock 拖出 cargo test 标签到正在运行的 Claude Code 面板上，显示五区域分屏引导（上方分屏、左侧分屏、切换会话、高亮的右侧分屏和下方分屏）。" width="100%">
</p>

### Canopy：可自由拼装的状态栏

面板标题栏和底部状态栏由 **18 个信息块** 构成，每一个都能放在任意一栏或两栏同时放：

| 面板级（10 项） | 窗口级（8 项） |
| :--- | :--- |
| 程序和标题、带改动标记的 Git 分支、工作目录、模型和推理强度、上下文用量、本轮和总耗时、Token 与预估费用、进程 CPU 和内存、agent 状态、账号用量 | 主机（点开看多机状态总览）、CPU 和内存、磁盘、网络、Git 领先 / 落后、待处理 agent 汇总、账号用量汇总（点开看各平台明细）、命令面板快捷键 |

从预设（`极简`、`均衡`、`单底部栏`）起步，在 `Arbor 设置 -> 状态栏与探测器` 里直接把信息块拖到不同区域；在别的布局里单独使用 [Arbor Canopy](arbor-canopy/RECIPE.md) 时，也可通过命令面板的 `Canopy: Customize Bars` 或底栏右侧齿轮打开同一编排器。所有面板标题栏和底栏共享同一个内存级 **Telemetry Hub**，开十个面板也不会跑重复探针；没放上去的信息块不执行任何探测，普通 shell 上不适用的项自动收起为 `0 px`，窗口隐藏时自动暂停轮询。

账号用量是可选功能，会把 Claude Code、Codex 和 Antigravity 的订阅额度统一换算成已用百分比（`5h`、`7d`）并显示重置倒计时。两个用量信息块默认全部关闭；关闭时 Arbor 不读任何凭据，也不发任何网络请求。

<p align="center">
  <img src="docs/media/canopy-studio.png" alt="Arbor 设置中的状态栏与探测器界面：包含极简、均衡、单底部栏预设，可跨栏拖放的窗格栏与底部窗口栏预览区，以及下方全部 18 项探测器托盘。" width="100%">
</p>

### 多机一致，贴合原生 Herdr

- **远程主机一视同仁。** 连接的 `herdr-core` 远程主机在树里各成一组，同样具备会话树、远程目录浏览、会话历史、多机健康总览和 Peek 窗口。
- **跨设备统一的项目强调色。** 每个工作区根据 Git `origin` 远程地址（或 `~` 相对路径）生成稳定的项目色，同一个仓库在笔记本、服务器和每个 Herdr 窗口里都是同一个颜色。手动挑的颜色会通过主机 sidecar 和 Herdr 的 `settings.json` 在多窗口与多设备间同步。
- **原生主题、铺满窗格与全屏 TUI 融合。** 继承你的浅色或深色主题，并接入 Herdr 原生 `Settings > Look` 选项，包括直角铺满边缘的 **Flush** 窗格风格和默认折叠子终端。全屏终端程序自己画背景色时，面板标题栏会自动贴合它的背景并调整文字对比度。
- **内置八种语言与可扩展设置页。** 自带 English、简体中文、繁體中文、日本語、한국어、Español、Français 和 Deutsch，在设置里随时切换，无需重启立即生效。配套作品可在 `mod.json` 中声明 `arborSettings` 扩展标签，自动嵌入 Arbor 设置并跟随当前界面语言。

### 由什么组成

五个彼此独立的 mod 加一个布局，纯 JavaScript，没有构建步骤。

| Mod | 位置 |
| :--- | :--- |
| `arbor-sidebar` | 左侧：目录树、收件箱、窄条、Quick Switcher、Folder Navigator 和 Arbor 设置 |
| `arbor-dock` | 顶部：Focus Dock、会话历史、MRU 切换器和跨区域拖拽提交执行器 |
| `arbor-pane` | 每个面板的 Canopy 标题栏与当前工作区 `+ New` 快速启动 |
| `arbor-status` | 底部：Canopy 状态栏、多机状态总览和账号用量弹窗 |
| `arbor-toast` | 右下角：应用内通知、Peek 窗口和后台系统通知 |

建议的终端安全快捷键放在 [`arbor/keys.json`](arbor/keys.json) 中（不会自动合并，按需添加到你的 Herdr `keys.json`）：

| 快捷键 | 操作 |
| :--- | :--- |
| <kbd>Cmd</kbd> <kbd>[</kbd> / <kbd>Cmd</kbd> <kbd>]</kbd>，或 <kbd>Alt</kbd> <kbd>←</kbd> / <kbd>Alt</kbd> <kbd>→</kbd> | 在会话间后退 / 前进 |
| <kbd>Ctrl</kbd> <kbd>Shift</kbd> <kbd>Tab</kbd> | 跳回上一个会话 |
| <kbd>Ctrl</kbd> <kbd>Tab</kbd> | 最近会话切换器（MRU） |

延伸阅读：[`RECIPE.md`](arbor/RECIPE.md)（每条外部命令、文件路径和网络请求的完整清单）· [设计决策](arbor/docs/adr/) · [术语表](arbor/GLOSSARY.md)（均为英文）

## 配套与独立作品

- [**Arbor Peek**](arbor-peek/RECIPE.md) — 将 `arbor-toast` 单独打包给任意 Herdr 布局使用。在布局根部加上 `"toast": "arbor-toast"`（可选再挂悬浮通知宿主），就能获得会话通知卡片、可直接按键批复的 Peek 窗口以及后台静音系统通知；不依赖 Arbor 其余部分，以英文和中性默认配置运行。
- [**Arbor Canopy**](arbor-canopy/RECIPE.md) — 将 `arbor-pane` 与 `arbor-status` 单独打包给任意 Herdr 布局使用。在布局中添加一个挂载 `arbor-status` 的 `"id": "status"` 块，即可启用 18 项可编排遥测信息块、可选账号用量以及独立的 `Canopy: Customize Bars` 编排弹窗。
- [**Account Manager**](account-manager/RECIPE.md) — 在本机与远程主机间切换隔离的 Claude Code 与 Antigravity CLI（`agy`）账号，无需改动 `~/.claude` 或 `~/.gemini/antigravity-cli`。支持对比 `5h`/`7d` 与双池额度快照、通过统一 Shell Hook 或分工具 PATH Shim 路由启动、在 Herdr 内登录新的托管配置、接入 Magpie 网关预设或带密钥保护的 API Endpoint 账号、临近额度时给出分组切换建议，并作为 `Accounts` 标签嵌入 Arbor 设置。附带 `herdr-accounts` Go 可执行程序（[设计说明](account-manager/docs/adr/0001-go-single-binary-host-engine-and-harness-contract.md)）。
- [**Agy Auto Resume**](agy-auto-resume/RECIPE.md) — 在本机和远程主机上运行轻量的 `herdr-agy-resume` 后台守护进程（[设计说明](agy-auto-resume/docs/adr/0001-host-daemon-is-a-go-binary.md)），监听 Antigravity（`agy`）原生 Stop Hook、将触发限流的会话持久化排队，并在额度窗口重置后安全发送 `continue`，合盖休眠或关闭 Herdr 照样生效。自动作为 `Auto Resume` 标签嵌入 Arbor 设置并跟随界面语言。
- [**Status Bar Editor**](status-bar-editor/RECIPE.md) — 面向本机及远程 SSH 主机（含原生 Windows Antigravity CLI）的全局终端状态栏可视化工作台，支持 Claude Code、Antigravity CLI、Codex CLI 与 Pi Coding Agent。可拖拽编排 27 项遥测片段与分隔符或勾选 Codex 33 项原生配置、自由拖宽实时 ANSI 预览、应用前逐行核对 Diff，并通过按主机备份与共享快照随时回滚。支持 8 种语言并作为 `Status Bar` 标签嵌入 Arbor 设置。
- [**Translate**](translate/RECIPE.md) — 浮在当前聚焦终端上的可拖拽、可双向缩放翻译放大镜，将 agent 的英文自然语言逐行替换成你的阅读语言，同时让行内代码、路径、代码块、Diff 与命令提示符原样透出。支持在底部 Composer 用母语回复并译为英文发送、原地点击批复权限菜单；使用你保存在本机的 Google Cloud Translation 凭据（v2 密钥或 v3 gcloud ADC），带本地缓存与月度软上限提醒。
- [**Voice**](voice/RECIPE.md) — macOS 本机离线语音听写，面向编码 agent 输入框。按住或按下 `⇧⌘Space`（或点击悬浮胶囊的麦克风按钮）边说边看实时预览，每次停顿由本机 `whisper.cpp` 识别并直接粘贴到聚焦的 agent，不按回车、不污染剪贴板历史。内置一键 Homebrew 安装、三档语音模型管理（`190–874 MB`）、自定义词表，以及 Arbor 设置内嵌标签页。

## 安装

需要 `herdr-app` 0.1.20 或更新版本。

**让你的编码 agent 来装**（推荐，它会先审查代码再安装）：

```text
Read https://github.com/giovannizhu/herdr-works and review the RECIPE.md and
source of the <work> work, reporting any external commands, network calls, or
file access. Then install it into my Herdr app home and run herdr-app check.
```

**或者用安装脚本：**

```sh
git clone https://github.com/giovannizhu/herdr-works.git
cd herdr-works
./install.sh --list              # 列出所有作品
./install.sh arbor               # 复制一件到 ~/.config/herdr-app
./install.sh --link arbor        # 或者用软链接，改了立即生效
./install.sh account-manager     # 安装任意配套或独立作品
```

安装脚本遵循 `$HERDR_APP_HOME`；已有同名的 mod 或布局会跳过，除非加 `--force`；不会修改你的 `keys.json`（若作品附带建议快捷键，脚本会打印 `<work>/keys.json` 的路径）；对于带 Go `cli/` 的作品会自动记录 `source.json` 以便从本地源码构建；装完后会对所有安装上的 mod 运行 `herdr-app check`。安装 `arbor` 后在 Herdr 里选择 **Arbor** 布局即可；`account-manager` 和 `agy-auto-resume` 的主机可执行程序可在 mod 界面内或通过 `<work>/install.sh` 安装。

## 每件作品怎么做

- **一个文件夹，自成一体。** 每件作品自带 mod、布局、建议快捷键、测试和文档。删掉文件夹就删干净了。
- **纯 JavaScript，原生 GPUI。** Mod 不打包、不压缩、不用 webview、没有构建步骤，你或你的 agent 可以直接阅读和修改任意一行。需要在 Herdr 之外运行的作品（`account-manager` 和 `agy-auto-resume`）将纯 JS mod 与 `<work>/cli/` 下零外部依赖的 Go 可执行程序配合使用。
- **事先完全披露。** 每份 `RECIPE.md` 都按相同的六段结构写明会执行的每条外部命令、读写的每个文件路径和每次网络请求。
- **决策有案可查。** 关键取舍记录在 `<work>/docs/adr/` 下的 ADR 里，并配有作品级 `GLOSSARY.md`。
- **脱离 Herdr 也能测试。** 纯逻辑放在 `core/` 中，无需启动 Herdr 就能直接运行 `node --test <work>/tests/*.test.js`；带 Go 模块的作品同时运行 `go vet`、`go test` 与跨平台构建检查。

## 参与贡献

欢迎提 Issue 和 Pull Request。提 Pull Request 之前，请先运行：

```sh
./scripts/check.sh <work>
```

它会检查说明书结构与占位符、JSON、GPUI 规范、镜像一致性、环境防泄漏、Go `cli/` 检查与跨平台构建以及 Node 测试，并运行 `herdr-app check`。编码规范与 UI 改动的验证方法见 [`CONTRIBUTING.md`](CONTRIBUTING.md)。

## 许可证

[MIT](LICENSE)
