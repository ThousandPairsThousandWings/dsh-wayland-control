# dsh-wayland-control

让 DeepSeek Harness 里的 Agent 操作 **Wayland 桌面**：截屏、点鼠标、打字、拖拽、滚轮、切窗口、换工作区——全部默认关闭，只有在 **设置 →「桌面控制」** 里打开总开关之后才会执行。

> 面向 DSH 0.2.3+。已在 **niri**（Wayland）上实测；其它暴露了虚拟键盘/虚拟指针协议的合成器（sway、labwc 等）理论可用，未逐一验证。

## 能力

| 工具 | 作用 |
|---|---|
| `screenshot` | 截屏返回 PNG；支持区域截取、按宽度缩放；坐标就是全屏像素坐标 |
| `screen_info` | 屏幕尺寸、Wayland 会话、合成器版本 |
| `pointer_move` / `click` / `scroll` / `drag` | 移动、点击（左/中/右，可多次）、滚轮、拖拽 |
| `type_text` / `press_key` | 输入任意 UTF-8 文本、按单个键（可带 ctrl/shift/alt/logo） |
| `list_windows` / `focus_window` / `close_window` | 列窗口、按 id 或标题聚焦、请求关闭 |
| `launch_app` | 通过合成器启动程序 |
| `list_workspaces` / `focus_workspace` | 工作区列表与切换 |

## 安装

**从 npm（推荐）**

```sh
dsh plugin --profile <profile> add dsh-wayland-control
```

桌面端请用应用内 **插件 → 添加插件**（profile 由桌面端管理，命令行 `--profile web` 装不到桌面端）。装完重启 DSH。

**从 GitHub 源码（还没有 npm 包时）**

```sh
dsh plugin --profile <profile> add github:ThousandPairsThousandWings/dsh-wayland-control
```

**从本地目录（开发）**

```sh
dsh plugin --profile <profile> add link:/absolute/path/to/dsh-wayland-control
```

或者用 DSH 会话里的 `plugin_manager` 安装这个目录。

## 总开关

**设置 →「桌面控制」** 里有一个开关：

- **每次 DSH 启动都默认关闭**；
- 关闭时，MCP 进程会拒绝每一个工具调用，不会截屏、点击或启动任何程序；
- 状态存在 `$DSH_HOME/wayland-control/gate.json`（默认 `~/.dsh/wayland-control/gate.json`）。

> ⚠️ 这是一个**意图开关**，不是安全边界：本机任何进程都能改那个 JSON；能访问 Wayland socket 的程序本来就能注入输入。它的目标是防止误操作和遗忘，而不是对抗本机程序。

## 实现

不依赖 root，也不用 `/dev/uinput`：

- **截图**：`grim`（wlr-screencopy）
- **键盘**：`wtype`（`zwp_virtual_keyboard_manager_v1`），随包编译
- **指针**：`niri-pointer`（`zwlr_virtual_pointer_manager_v1`），本仓库自带 C 源码
- **窗口 / 工作区 / 启动**：`niri msg` IPC
- **桥接**：官方 `@deepseek-ai/dsh-mcp-client`（stdio），工具名 `mcp__desktop__*`

## 从源码构建输入帮手

仓库里带有预编译的 `bin/`（x86_64），也可以自己构建：

```sh
bash scripts/build.sh
```

需要 `gcc`、`wayland-scanner`、`pkg-config`，以及 `wayland-client`、`xkbcommon` 的开发文件。协议 XML 已随包提供，构建时不需要联网。

## 测试

```sh
node test/smoke.mjs
```

验证 MCP 握手、工具列表、开关拦截；有 Wayland 会话时会额外跑一次真实调用。

## 已知限制

- 纯像素操作：没有语义 UI 树/OCR，位置靠看截图判断；
- 截图不含鼠标指针；暂不支持剪贴板、多显示器坐标；
- 窗口操作依赖 `niri msg`，换合成器需要改这部分；
- 开关只约束 MCP 工具，不约束同一用户的其它进程。

## 许可

- 本仓库代码：MIT（见 `LICENSE`）
- `src/wtype-main.c`：来自 [wtype](https://github.com/atx/wtype)，MIT
- `src/*.xml`：wlroots / Wayland 协议定义，MIT

详见 `NOTICE`。
