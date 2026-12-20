# 轨迹 · Trajectory

[English](README.md) · [简体中文](README.zh-CN.md) · [繁體中文](README.zh-TW.md)

在 [Orca](https://github.com/stablyai/orca) 右侧栏回看当前工作区的原生聊天。点时间线上的红色标记，就能找到失败的工具调用，查看当时的命令、参数、结果和耗时。

本插件的实现参考了 [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness) 的「轨迹」功能。

![轨迹在 Orca 侧栏按轮次展示会话和工具耗时](assets/cover.webp)

## 界面语言

面板跟随 Orca 的界面语言，支持简体中文、繁体中文和英文。其他语言使用英文。切换 Orca 语言后，如果已经打开的面板还显示原来的语言，关闭后重新打开即可。

日期和耗时按界面语言显示。时间线统一采用本地时区的 24 小时制。聊天、工具名称、参数和结果保留原文。插件列表、侧栏标签 **Trajectory**、配图和演示使用英文。

## 从 GitHub 安装

需要 Orca 桌面版 **1.4.313 或更高版本**，并在设置中启用插件。在 Orca 内置终端运行以下命令，直接从本仓库的 `main` 分支安装。

```sh
orca plugin install BruceCheung666/orca-plugin-trajectory@main --json
```

首次安装通常会返回 `approval_required`。确认来源是本仓库，检查下方[权限说明](#权限与数据)，再运行本机返回的 `error.data.command`。该命令含有与这次安装对应的授权指纹。

打开本机工作区，点击右侧栏的活动曲线图标 **Trajectory**。也可以用命令打开。

```sh
orca plugin open brucecheung666.agent-trajectory --panel agent-trajectory --json
```

<details>
<summary>更新、停用和卸载</summary>

GitHub 安装使用 `brucecheung666.agent-trajectory`。从本地文件夹加载时，Orca 会使用 `local.agent-trajectory`。如果侧栏出现两个同名面板，可先用 `orca plugin list --json` 核对来源，再停用不需要的那一份。

```sh
# 更新到 main 分支的最新提交
orca plugin update brucecheung666.agent-trajectory --json

# 停用插件
orca plugin disable brucecheung666.agent-trajectory --json

# 卸载插件
orca plugin uninstall brucecheung666.agent-trajectory --json
```

</details>

## 跟着示例试一次

下载[合成示例 session.v4.jsonl](https://raw.githubusercontent.com/BruceCheung666/orca-plugin-trajectory/main/examples/session.v4.jsonl)，在面板右上角点 **导入轨迹**，选中保存的文件。示例记录了空购物车多算 6 美元运费、修复后复测的过程。

1. 点 **异常**，打开第一轮失败的 `bash` 调用。结果里能看到 `Expected: 0` 和 `Received: 6`。
2. 切到 **参数**，确认运行的命令是 `pnpm test cart.test.ts`。
3. 关闭详情，回到 **全部**，打开第二轮的 `bash` 调用。点 **结果** 查看 `8 passed`。

![从第一次失败到复测通过的完整操作演示，使用合成会话](assets/demo.gif)

导入期间暂停读取本机会话，点击 **返回本机** 即可切回。所有截图和动图都使用合成数据，示例对话为英文。

## 会话统计

点击侧栏顶部的 **统计**。示例会话总耗时 16.7 秒，3 次工具调用中 1 次失败，失败率为 33.3%。两次 `bash` 调用合计耗时 5.8 秒，排在首位，随后是耗时 630 毫秒的 `edit`。

统计覆盖所选会话自上次清空上下文以来的全部可见记录，包括尚未加载的历史页。搜索和筛选不会改变统计结果。会话仍在进行时，点击 **刷新统计** 获取最新数据。离线导入时统计文件中支持的事件。

- **总耗时** 从最早一次活动算到最晚一次，包含中间的等待时间。并行调用重叠的时间只计一次。
- **工具调用** 包含子调用，单独的结果消息不重复计数。**失败率** 等于失败次数除以成功与失败的总次数。进行中、中断和未确认的调用不计入分母。没有明确结果或耗时记录时显示 `—`。
- **工具累计耗时排行** 按累计耗时从高到低列出前 10 种工具。平均耗时只计算有耗时记录的调用。并行和嵌套调用的累计耗时可能超过会话总耗时。

![示例会话中的工具耗时排行和已脱敏的授权请求头](assets/statistics.webp)

## 阅读时间线

| 想查看的内容 | 操作 |
| --- | --- |
| 另一个会话 | 顶部下拉框列出当前聚焦工作区最近的会话。默认选择最近活跃的一条，可能与当前聊天标签不同。 |
| 某一步的耗时 | 概览从上到下展示输入与状态、助手、工具与文件变更。点击标记定位记录，悬停查看时间。 |
| 较长的调用链 | 点轮次标题折叠整轮，点调用旁的小箭头折叠已关联的子调用。点轮次右侧的耗时查看整轮详情。 |
| 失败、中断或未确认的操作 | 点 **异常**。筛选保留完整时间刻度，便于比较异常发生的位置。 |
| 一条命令或调用 ID | 按 `/` 搜索已加载的名称、摘要、状态和调用 ID。打开详情后用 `↑` `↓` 切换记录，按 `Esc` 关闭。 |
| 更早的记录 | 向上滚动，在顶部点 **加载更早的记录**。加载历史会暂停自动刷新，点 **回到最新** 恢复跟随。 |

<details>
<summary>查看浅色与深色截图</summary>

![浅色时间线与失败的测试结果](assets/timeline.webp)

![深色异常筛选、调用参数和离线复测结果](assets/inspect.webp)

</details>

## 权限与数据

| Orca 请求的权限 | 轨迹如何使用 |
| --- | --- |
| `trusted-worker` | 允许以当前系统用户身份运行本机代码，具备文件访问能力。插件从宿主提供的数据目录只读打开 `agent-session-domain.db`，并启用 SQLite 的 `query_only`。 |
| `workspace:read` | 允许读取工作区、项目和终端等元数据。插件调用 `workspace.readContext` 和 `workspace.list` 定位当前本机工作区，并监听工作区切换。 |

插件按工作区、执行主机、会话、日志代际和上下文清空位置筛选记录，排除隐藏、已遗忘和独立推理记录。工具的压缩输出在打开对应详情时才解码。插件不联网、不写入会话、不执行记录里的命令，也不读取附件内容。

预览和详情会用 `••••` 隐藏识别出的 API 密钥、令牌、密码和私钥。原生记录在工作进程中脱敏，导入文件只在面板内存中解析，不改动原始数据库或文件。点击 **复制当前内容** 会保留脱敏标记。若宿主限制剪贴板访问，面板会选中同一段文字供手动复制。规则可能漏掉敏感内容或误判普通文本，分享截图或复制内容前请再次检查。

## 兼容性与限制

- 原生会话依赖 Orca 的内部 SQLite 格式。版本升级可能改变表结构。遇到日志不可用时，请检查当前是否为本机工作区、是否已有原生聊天，再尝试刷新。SSH 工作区和外部终端记录不在读取范围内。
- 面板打开后约每 2 秒刷新一次。列出最近 100 个有可见消息的会话，每页最多 120 项。时间线计数、搜索和筛选针对已加载的记录，**统计** 覆盖完整可见会话。
- 时间不完整时按事件顺序绘图，未知耗时显示为 `—`。上下文用量来自该轮最近的记录，`≈` 表示估计。插件无法补全宿主没有保存的首 token 延迟、计费数据或完整输出。
- 原生详情的参数、结果和代码分别最多显示 48,000、78,000 和 28,000 个 UTF-16 单元。内容过大、已截断或无法解码时，详情区会提示。
- 离线预览支持 DeepSeek Harness 的 `session.v4.jsonl`，上限为 12 MiB、40,000 行。面板按调用 ID 关联工具与结果，略过不支持的事件。示例仅用于预览，导入不会恢复或执行会话。

## 本地开发

插件使用原生 HTML、CSS 和 ES 模块，无需构建或安装 npm 运行时依赖。若已安装 TypeScript，生成 Orca 类型后可运行 `tsc -p .` 检查宿主测试、语言包、时间线模型和格式化代码。使用带有 `node:sqlite` 和 Zstandard 支持的 Node.js（例如 Node.js 24），在插件根目录运行以下检查。

```sh
orca plugin types . --json
orca plugin validate . --json
orca plugin inspect . --json
orca plugin test . --json
orca plugin check . --json
```

运行 `node --test tests/*.test.mjs` 可检查日志读取、语言匹配、离线导入、统计和脱敏。测试使用临时合成数据库。HTML 面板的交互可用 `orca plugin dev load . --json` 加载后，按上面的示例步骤检查。结束后运行 `orca plugin dev unload . --json`。

- [工作区识别与请求处理](src/worker.mjs) · [只读查询](src/journal.mjs) · [原生事件转换](src/project.mjs)
- [分组与时间线](panel/model.mjs) · [离线解析](panel/import.mjs) · [面板交互](panel/app.mjs)
- [语言匹配与翻译](locales/index.mjs) · [面板文案和时间格式](panel/i18n.mjs)
- [会话统计](shared/stats.mjs) · [凭据脱敏](shared/redact.mjs)

## 许可证

[MIT](LICENSE) © 2026 BruceCheung666
