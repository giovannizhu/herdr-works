<p align="center">
  <picture>
    <source media="(prefers-color-scheme: light)" srcset="docs/media/hero-light.png">
    <img src="docs/media/hero-dark.png" alt="herdr-works 的主布局 Arbor：左侧按文件夹、仓库和分支把 agent 与终端归成一棵树，中间是正在干活的编码 agent，前方浮着一个 Peek 窗口，正在请求允许执行 npm publish --dry-run。" width="100%">
  </picture>
</p>

<h1 align="center">herdr-works</h1>

<p align="center">
  <a href="https://herdr.dev">Herdr</a> 的布局与 mod 合集，为日常使用而做，代码写给人读。<br>
  每一件都能单独安装，都是纯 JavaScript，会执行的每条命令都写在明处。
</p>

<p align="center">
  <a href="README.md">English</a> · <b>简体中文</b>
</p>

<p align="center">
  <a href="#作品">作品</a> ·
  <a href="#安装">安装</a> ·
  <a href="#每件作品怎么做">怎么做</a> ·
  <a href="LICENSE">MIT</a>
</p>

---

## 作品

| 作品 | 类型 | 做什么 |
| :--- | :--- | :--- |
| [**Arbor**](arbor/RECIPE.md) | 布局、5 个 mod、快捷键 | 把每个 agent 和终端归到它所在的机器、文件夹、仓库和分支下，并告诉你哪一个在等你。 |

后面还会有更多作品。每件都在自己的文件夹里，各自独立安装。

## Arbor

**你跑的每个编码 agent，都归档在它的代码所在的地方。**

三台机器上开着十个 agent，标签栏就只剩一片噪音。Arbor 换成你本来就熟悉的结构：机器、文件夹、仓库、分支、会话。需要你处理的那一个会浮到最上面，其余的保持安静，直到它们干完。

<p align="center">
  <img src="arbor/docs/media/peek.gif" alt="另一个工作区里的 agent 请求权限。角落弹出一条通知，Peek 在小窗里打开这个 agent 的提问，选择 Yes 后 agent 继续工作，你不用离开当前会话。" width="100%">
</p>

| | |
| :--- | :--- |
| **树，而不是标签页** | 会话挂在它真实的文件夹、Git 仓库和 worktree 分支下面，你连接的每台机器都一样。重要的置顶，做完的归档。 |
| **只提醒该提醒的** | 四种状态（`待处理`、`运行中`、`已完成`、`空闲`）在侧边栏、Dock、面板标题栏和状态栏里长得一样。颜色只花在这四种状态上。 |
| **不切换也能回复** | agent 有事问你时，通知会打开一个 Peek 窗口显示它的提问。批准、选一个选项或打字回复，人还留在原处。 |
| **Focus Dock** | 你手上正在做的那几个会话，不管在哪个文件夹。前进后退历史、最近会话切换器，拖动即可分屏或交换面板。 |
| **Canopy** | 面板标题栏和状态栏，显示模型、上下文用量、费用、Git 分支、CPU、内存、磁盘和网络。挑你要的信息块，没选的不占任何开销。 |
| **贴合你的 Herdr** | 跟随你的浅色或深色主题。内置 English、简体中文、繁體中文、日本語、한국어、Español、Français 和 Deutsch。Herdr 能跑的地方它都能跑，包括远程机器和 WSL。 |

Arbor 由五个 mod 和一个布局组成，没有构建步骤；除非你打开账户用量信息块，否则不发任何网络请求。

| Mod | 位置 |
| :--- | :--- |
| `arbor-sidebar` | 左侧：目录树、收件箱、切换器和设置 |
| `arbor-dock` | 顶部：Focus Dock |
| `arbor-pane` | 每个面板的标题栏 |
| `arbor-status` | 底部：状态栏 |
| `arbor-toast` | 右下角：通知和 Peek 窗口 |

随布局一起安装的建议快捷键：

| 快捷键 | 操作 |
| :--- | :--- |
| <kbd>Cmd</kbd> <kbd>[</kbd> / <kbd>Cmd</kbd> <kbd>]</kbd> | 在会话间后退 / 前进 |
| <kbd>Ctrl</kbd> <kbd>Shift</kbd> <kbd>Tab</kbd> | 跳回上一个会话 |
| <kbd>Ctrl</kbd> <kbd>Tab</kbd> | 最近会话切换器 |

延伸阅读：[说明书](arbor/RECIPE.md) · [设计决策](arbor/docs/adr/) · [术语表](arbor/GLOSSARY.md)（均为英文）

## 安装

需要 `herdr-app` 0.1.20 或更新版本。

**让你的编码 agent 来装**（推荐，它会先读代码再安装）：

```text
Read https://github.com/giovannizhu/herdr-works and review the RECIPE.md and
source of the arbor work, reporting any external commands, network calls, or
file access. Then install it into my Herdr app home and run herdr-app check.
```

**或者用安装脚本：**

```sh
git clone https://github.com/giovannizhu/herdr-works.git
cd herdr-works
./install.sh --list         # 列出所有作品
./install.sh arbor          # 复制一件到 ~/.config/herdr-app
./install.sh --link arbor   # 或者用软链接，改了立即生效
```

安装脚本遵循 `$HERDR_APP_HOME`；已有同名的 mod 或布局会跳过，除非你加 `--force`；不碰你的 `keys.json`；装完会对装上的内容运行 `herdr-app check`。装好 Arbor 后，在 Herdr 里选择 **Arbor** 布局即可。

## 每件作品怎么做

- **一个文件夹，互不共享。** 每件作品自带 mod、布局、快捷键、测试和文档。删掉文件夹就删干净了。
- **纯 JavaScript。** 不压缩、不打包、没有编译产物。你或你的 agent 可以读懂、改动任意一行。
- **事先全部说明。** 每份 `RECIPE.md` 都用同一组标题，列出这件作品会执行的每条外部命令、读写的每个文件路径和每次网络请求：你会看到什么、它怎么运作、由什么组成、要注意什么、怎样算完成。
- **决策有记录。** 影响作品形态的选择都写成 ADR，放在 `<work>/docs/adr/`。
- **脱离 Herdr 也能测试。** `node --test <work>/tests/*.test.js` 在普通 Node 上运行逻辑测试。

## 参与贡献

欢迎提 Issue 和 Pull Request。提 Pull Request 之前，请先运行：

```sh
./scripts/check.sh <work>
```

它会检查说明书、JSON、mod 规范和测试，并运行 `herdr-app check`。编码规范和 UI 改动的验证方法见 [`CONTRIBUTING.md`](CONTRIBUTING.md)。

## 许可证

[MIT](LICENSE)
