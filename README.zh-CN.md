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
  <a href="#account-manager">Account Manager</a> ·
  <a href="#agy-auto-resume">Agy Auto Resume</a> ·
  <a href="#status-bar-editor">Status Bar Editor</a> ·
  <a href="#translate">Translate</a> ·
  <a href="#voice">Voice</a> ·
  <a href="#安装">安装</a> ·
  <a href="#每件作品怎么做">怎么做</a> ·
  <a href="LICENSE">MIT</a>
</p>

---

## 作品

| 作品 | 类型 | 做什么 |
| :--- | :--- | :--- |
| [**Arbor**](arbor/RECIPE.md) | 布局、5 个 mod、建议快捷键 | 面向多机、多编码 agent 的完整工作区：按目录和 worktree 归档的空间目录树、跨项目 Focus Dock、直读对话记录的 Peek 窗口、Canopy 遥测状态栏，以及一键 resume。 |
| [**Arbor Peek**](arbor-peek/RECIPE.md) | 独立 mod（`arbor-toast`） | 将 Arbor 的 agent 通知、悬浮画中画 Peek 窗口与后台静音桌面通知单独打包，适用于任意 Herdr 布局。 |
| [**Arbor Canopy**](arbor-canopy/RECIPE.md) | 独立 mod（`arbor-pane`、`arbor-status`） | 将 Arbor 的可组合面板标题栏与状态栏（18 项信息块 + 拖拽编排器）单独打包，适用于任意 Herdr 布局。 |
| [**Account Manager**](account-manager/RECIPE.md) | Mod + Go 可执行程序 | 在本机与远程主机间切换隔离的 Claude Code 与 Antigravity CLI（`agy`）账号，对比额度窗口，通过 Shell Hook 或 PATH Shim 路由启动，并支持 Magpie Links 与自定义 API Endpoint。附带 `herdr-accounts`（[原因](account-manager/docs/adr/0001-go-single-binary-host-engine-and-harness-contract.md)）。 |
| [**Agy Auto Resume**](agy-auto-resume/RECIPE.md) | Mod + Go 后台守护进程 | 通过原生 Stop Hook 监听本机和远程主机上的 Antigravity（`agy`）会话，在额度或限流窗口重置后自动发送 `continue`，即使合盖休眠或关掉 Herdr 也能续跑。附带 `herdr-agy-resume`（[原因](agy-auto-resume/docs/adr/0001-host-daemon-is-a-go-binary.md)）。 |
| [**Status Bar Editor**](status-bar-editor/RECIPE.md) | 独立工作台 mod | 可视化拖拽编辑器，提供可缩放实时 ANSI 预览、应用前 Diff 确认的多目标写入、备份与共享快照，覆盖本机与远程主机上的 Claude Code、Antigravity CLI、Codex CLI 与 Pi 状态栏。 |
| [**Translate**](translate/RECIPE.md) | 悬浮 mod、建议快捷键 | 贴在当前聚焦终端上的逐行翻译放大镜与回复 Composer，使用你自己的 Google Cloud Translation 凭据，行内代码、Diff 与提示符原样透出。 |
| [**Voice**](voice/RECIPE.md) | 悬浮与设置 mod、建议快捷键 | macOS 本机离线语音听写，直接输入编码 agent 输入框：基于 `whisper.cpp` 与 Silero VAD，支持实时预览、停顿分段粘贴、结合项目上下文的词表提示，以及内置模型管理器。 |

每件作品都在自己的文件夹里，各自独立安装。带 Arbor 设置扩展标签的作品（`Account Manager`、`Agy Auto Resume`、`Status Bar Editor`、`Translate` 和 `Voice`）在安装 Arbor 后会自动嵌入 **Arbor 设置**。

## Arbor

**跨多台机器同时跑一堆编码 agent 时，依然保持清醒的工作区。**

Arbor 用五个彼此协同的 mod（`arbor-sidebar`、`arbor-dock`、`arbor-pane`、`arbor-status`、`arbor-toast`）替换 Herdr 的侧边栏、标签栏、面板标题栏、底栏与通知弹窗，共用同一套“代码在哪、哪个 agent 在等你”的状态模型。

- **空间目录树与 Focus Dock**：按 `机器 › 文件夹 › 仓库 › 分支` 归档会话，关联的 Git worktree 自动归入主仓库；自带零后台进程的休眠工作区、可选收件箱与 `To-Do` 待办跟进队列、可折叠窄条、Quick Switcher 与跨机器 Folder Navigator。顶部独立的单行或多行 **Focus Dock** 跨项目收纳置顶项和访问过的标签，并支持 `< >` 前进后退历史、一键切回上一个会话与 MRU 切换器。
- **统一注意力与 Peek 窗口**：四种状态（`待处理`、`运行中`、`已完成`、`空闲`）在每处界面保持完全一致。角落堆叠的应用内通知与后台静音系统通知，配合直读对话记录的悬浮 **Peek 窗口**，让你不必离开当前标签，就能阅读回复、按键批复权限菜单（`1–9`、`Enter`、`Esc`）或直接发一句快速指令。
- **恢复、重命名、原地重启与拖拽分屏**：按工作区浏览 Claude Code、Codex 与 Antigravity 历史对话一键 resume；原地重启 agent 不丢分屏和置顶；重命名跨设备并同步写回 agent 历史；跨区域拖拽会话即可四向分屏或拆出独立面板；活跃 agent 全程受两步 `End?` 防误关保护。
- **Canopy 可组合遥测状态栏**：在 `Arbor 设置 → 状态栏与探测器` 中自由排布 **18 个可组合信息块**（程序、分支、模型、上下文、费用、agent 状态、主机负载、Git 同步状态、可选账号用量等）到面板标题栏与底部状态栏；全部由同一个共享 Telemetry Hub 驱动，零重复探测，未放置账号用量时零网络请求。
- **多机一致、原生观感与 8 种语言**：远程 `herdr-core` 主机一视同仁，跨设备保持统一的仓库项目强调色，适配浅色/深色主题与 Flush 铺满窗格，支持全屏 TUI 标题栏色彩融合，并可在 8 种语言（English、简体中文、繁體中文、日本語、한국어、Español、Français、Deutsch）间即时切换。

<p align="center">
  <img src="arbor/docs/media/peek.gif" alt="另一个工作区里的 agent 请求权限。角落弹出一条通知，Peek 在浮动小窗里打开这个 agent 的提问，选择 Yes 后 agent 继续工作，你不用离开当前会话。" width="100%">
</p>

> **单独使用 Peek 或 Canopy：** 不想换整套 Arbor 布局？单独安装 [**Arbor Peek**](arbor-peek/RECIPE.md)（`arbor-toast`）即可在任意 Herdr 布局里获得 agent 通知与悬浮 Peek 窗口，或安装 [**Arbor Canopy**](arbor-canopy/RECIPE.md)（`arbor-pane`、`arbor-status`）获得 18 项遥测状态栏与拖拽编排器。

建议的终端安全快捷键放在 [`arbor/keys.json`](arbor/keys.json) 中（`Cmd+[` / `Cmd+]` 或 `Alt+←` / `Alt+→` 用于会话历史前进后退，`Ctrl+Shift+Tab` 切回上一个会话，`Ctrl+Tab` 打开 MRU 切换器）。

延伸阅读：[`RECIPE.md`](arbor/RECIPE.md) · [设计决策](arbor/docs/adr/) · [术语表](arbor/GLOSSARY.md)

---

## Account Manager

**无需改动默认配置，自由切换相互隔离的 Claude Code 与 Antigravity CLI 账号。**

Account Manager 将原生 GPUI 控制台与静态编译的 `herdr-accounts` Go 可执行程序配对，让你在本机和远程主机上并行使用多个账号，同时完全不碰 `~/.claude` 和 `~/.gemini/antigravity-cli`。

- **隔离的托管配置（Managed Profiles）**：每个配置独立保存凭据与活跃会话，同时通过分层共享（Tiered Sharing）复用默认账号的对话历史、Skills 与合并配置。可直接在 Herdr 内登录新账号，或一键在新标签页用指定账号启动。
- **额度快照与切换建议**：跨主机对比 Claude 的 `5h`/`7d` 额度窗口与 Antigravity 双池额度（`Gemini Models`、`Claude and GPT models`），在当前账号接近上限时给出按分组感知的切换建议。
- **统一路由**：通过带标记的 Bash/Zsh/Fish Shell Hook 或可选的分工具 PATH Shim 路由普通的 `claude` 与 `agy` 启动命令，遇到损坏指针或不兼容二进制时 fail-closed 拦停，并导出 `HERDR_ACCOUNTS_ACCOUNT` 供状态栏和 Arbor 使用。
- **Magpie Links 与 API Endpoints（Claude Code）**：并行启动带分层模型覆盖的 Magpie 网关预设，或添加自定义 API Endpoint 账号——密钥仅存于 macOS 钥匙串或主机文件中，绝不进入 mod。
- **贴合原生体验**：内置本机与远程主机一键安装/更新二进制程序，支持作为停靠面板、弹窗、标签页或 **Arbor 设置 → 账号** 标签页打开，内置 8 种语言。

<p align="center">
  <img src="account-manager/preview.png" alt="Account Manager 弹窗，展示 Claude Code 账号、等待填入密钥的 API Endpoint 账号，以及带分层模型映射、网关状态和 5h/7d 额度条的 Magpie Links。" width="100%">
</p>

延伸阅读：[`RECIPE.md`](account-manager/RECIPE.md) · [设计决策](account-manager/docs/adr/) · [术语表](account-manager/GLOSSARY.md)

---

## Agy Auto Resume

**额度或限流窗口重置后，自动续跑 Antigravity（`agy`）会话。**

Agy Auto Resume 在本机和每台远程主机上运行轻量的 `herdr-agy-resume` 后台守护进程，即使笔记本合盖休眠或 Herdr 已关闭，被限流的 Antigravity 会话也能在窗口重置后可靠续跑。

- **原生 Stop Hook + 持久化队列**：直接监听 Antigravity 原生 Stop Hook（零 TUI 抓屏），将每台主机的续跑队列持久化到磁盘，并在发送 `continue` 前确认目标终端处于安全活跃状态。
- **多机控制面板**：自动发现本机和已连接的远程主机，以清晰的主机卡片展示状态（`就绪`、`已暂停`、`需要配置`、`未安装`、`需要更新`、`离线`）、实时重置倒计时、逐主机开关和单会话取消。
- **一键安装与更新**：仅在你点击时安装二进制、注册 Stop Hook 并配置系统用户服务（`launchd`、`systemd`、Windows Run），覆盖 macOS、Linux、原生 Windows 与远程 SSH 主机。
- **贴合原生体验**：可独立作为弹窗、标签页或右侧面板打开，也可内嵌为 **Arbor 设置 → 自动续跑** 标签页，内置 8 种语言。

<p align="center">
  <img src="agy-auto-resume/preview.png" alt="浮在 Arbor 之上的 Agy Auto Resume 弹窗，显示本机处于就绪状态、开关已开启，以及两个等待额度重置倒计时的 Antigravity 会话。" width="100%">
</p>

延伸阅读：[`RECIPE.md`](agy-auto-resume/RECIPE.md) · [设计决策](agy-auto-resume/docs/adr/) · [术语表](agy-auto-resume/GLOSSARY.md)

---

## Status Bar Editor

**面向 Claude Code、Antigravity CLI、Codex CLI 与 Pi 状态栏的可视化工作台。**

无需手改 JSON、TOML 或 shell 脚本，即可在本机或已连接的远程 SSH 主机上设计、预览、应用、快照和恢复全局终端状态栏。

- **共享配置与单目标覆盖**：从 27 个实时预览遥测片段中拖拽编排，最多支持 3 行双车道布局与自定义分隔符；或勾选与排序全部 33 项原生 Codex `StatusLineItem`。
- **可缩放实时 ANSI 预览**：在 5 种预设场景下将终端预览宽度从 `48` 列自由拖放到 `200` 列，并点击 **运行真实测试** 在当前主机上内联对比模拟输出与真实输出。
- **应用前 Diff 确认与随时回滚**：每次写入均显式确认、具备 CAS 并发保护并在改动 `~/.claude/settings.json`、`~/.gemini/antigravity-cli/settings.json`、`~/.codex/config.toml` 或 Pi 扩展前展示逐行 Diff；首次接管自动保留原始备份，同时支持按主机滚动历史与跨主机命名快照。
- **多机支持与 Arbor 融合**：支持 macOS、Linux、远程 SSH 主机与原生 Windows Antigravity CLI；可作为弹窗、全屏标签页或 **Arbor 设置 → 状态栏** 快速入口打开，内置 8 种语言。

<p align="center">
  <img src="status-bar-editor/preview.png" alt="Status Bar Editor 工作台：上方为可缩放的 120 列实时 ANSI 预览，左侧是 27 项片段面板，中间是双车道拖拽画布，右侧是片段样式检查器。" width="100%">
</p>

延伸阅读：[`RECIPE.md`](status-bar-editor/RECIPE.md) · [设计决策](status-bar-editor/docs/adr/) · [术语表](status-bar-editor/GLOSSARY.md)

---

## Translate

**逐行对齐的终端翻译浮层，代码与 Diff 原样透出。**

Translate 会在当前聚焦的终端上方浮起一块翻译放大镜（Loupe），将 agent 的英文自然语言逐行渲染为你的阅读语言，同时让代码块、Diff 和命令提示符原样透出。

- **悬浮放大镜与让出交互（Yield）**：按 `Cmd+Shift+Y`（macOS）或 `Alt+Shift+T`（可在设置中自定义）开关，支持拖动和两侧边缘缩放；按住 `Space` 进入 X-Ray 透视，点击或滚动时自动退避为暂停胶囊，把输入直接还给终端。
- **代码无损且可交互**：行内代码、路径、标识符与保护词保持原文；代码块、Diff 和工具摘要原样放行；卡住的编号权限菜单会自动转为可点击的翻译卡片；底部 **Composer** 让你用母语写回复，发送前自动译回英文。
- **私密且可控成本**：使用保存在本机的 Google Cloud Translation 凭据（v2 API 密钥或 v3 gcloud ADC），内置本地 LRU 缓存、流式输出防抖延迟、长段落费用断路器以及月度软上限提醒。
- **独立使用或融入 Arbor**：适用于任意 Herdr 布局，安装 Arbor 后其设置面板自动嵌入为 **Arbor 设置 → 翻译**。

<p align="center">
  <img src="translate/preview.png" alt="浮在 agent 终端上的 Translate 放大镜：中文译文与英文正文逐行对齐，代码 Diff 和工具摘要保持原文，下方回复 Composer 正将一句中文指令译为英文。" width="100%">
</p>

延伸阅读：[`RECIPE.md`](translate/RECIPE.md) · [设计决策](translate/docs/adr/) · [术语表](translate/GLOSSARY.md)

---

## Voice

**macOS 本机离线语音听写，直接输入你的编码 agent 输入框。**

Voice 在 Herdr 之上浮起一颗紧凑的 **胶囊（Capsule）**，背后通过 Unix Socket 连接本机 `whisper.cpp` 引擎——语音数据从不离开你的 Mac。

- **按住或轻点即可听写**：按 `⇧⌘Space` 或点击胶囊麦克风（长按 `350 ms`，或轻点保持监听），边说边看实时预览；每次 `0.7 s` 停顿便将完成的分段直接粘贴进当前聚焦的 agent，不按回车、也不污染剪贴板历史。听写中途切去别的面板时，识别出的内容会安全暂存为待粘贴分段，等你回来再送入。
- **结合项目上下文的准确度与规整**：自动以当前 Git 分支、最近修改的文件名和自定义词表为识别预热；按 macOS 语言与地区设置规整简繁体中文，并自动处理中英文混排空格。
- **一键安装与模型管理器**：带实时进度安装缺失的 Homebrew 依赖（`whisper.cpp`、`ffmpeg`）与带校验和的语音/VAD 模型，可在目录里的三档模型（`190–874 MB`）间自由切换，或直接复用 Mac 上已有的同款模型。
- **可定制胶囊与 Arbor 融合**：提供四种胶囊尺寸（`Mini`、`Narrow`、`Standard`、`Wide`）、空闲自动隐藏（`⌥⇧⌘Space`）与原地改键，支持独立打开设置或内嵌为 **Arbor 设置 → 语音**，内置 8 种语言。

<p align="center">
  <img src="voice/preview.png" alt="浮在终端面板上的 Voice 胶囊正在聆听，显示红色停止按钮、实时音量条、识别中的预览文字与目标 agent 标签。" width="500">
</p>

延伸阅读：[`RECIPE.md`](voice/RECIPE.md) · [设计决策](voice/docs/adr/) · [术语表](voice/GLOSSARY.md)

---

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
