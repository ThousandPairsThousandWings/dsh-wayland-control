# 桌面控制（Wayland）

把本机桌面操作暴露成 MCP 工具，Agent 通过 `mcp__desktop__*` 调用。

## 总开关

设置 →「桌面控制」里有一个开关。**每次 DSH 启动都默认关闭**；关闭时 MCP 进程会拒绝所有工具调用，只有用户在这里打开后 Agent 才能操作桌面。状态文件：`$DSH_HOME/wayland-control/gate.json`。

> 这是意图开关，不是安全边界：本机进程可以修改状态文件。

## 工具

| 工具 | 作用 |
|---|---|
| `screenshot` / `screen_info` | 截屏、屏幕与会话信息 |
| `pointer_move` / `click` / `scroll` / `drag` | 鼠标操作 |
| `type_text` / `press_key` | 键盘输入 |
| `list_windows` / `focus_window` / `close_window` | 窗口管理 |
| `launch_app` | 启动程序 |
| `list_workspaces` / `focus_workspace` | 工作区 |

## 实现

- 截图：`grim`
- 键盘：`wtype`（源码随包，`bin/wtype`）
- 指针：`bin/niri-pointer`（C 源码 `src/niri-pointer.c`）
- 窗口：`niri msg` IPC
- 桥接：`@deepseek-ai/dsh-mcp-client`（stdio）

不需要 root，不使用 `/dev/uinput`。

## 安全边界

- 只在本机运行，无网络监听；
- `launch_app`、键盘输入会真实操作用户桌面；
- 需要合成器支持 `zwlr_virtual_pointer_manager_v1` 与 `zwp_virtual_keyboard_manager_v1`；niri 已实测。
