# BeatSpider 新版源码

v4.3.0 以 GitHub 预发行版分发。组合筛选、快照、离线批处理和网页版筛选等新增功能仍可能不稳定。建议先用示例验证规则，核对曲目、版本 Hash 和顺序后再使用导出的歌单。见 [v4.3.0 发布页](https://github.com/burynumb/BeatSpider-Next/releases/tag/v4.3.0)。

Windows x64 便携 ZIP 含兼容工具、使用说明和示例。完整解压到可写目录后，双击 `启动新版.exe`，无需安装 Node.js。发布页另提供单文件 `BeatSpider.html` 和下载校验清单 `SHA256SUMS.txt`。源码可按下方步骤直接启动。

## 分类

| 路径 | 职责 |
| --- | --- |
| `src/desktop/` | Electron 窗口、系统文件对话框、IPC、原版工具入口及根目录启动器源码 |
| `src/core/` | 来源检索、筛选、下载队列、本地歌曲与文件操作 |
| `src/renderer/` | 中文界面、样式与页面交互；`modules/` 放可复用界面模块 |
| `src/viewer/` | ArcViewer WebGL 的独立离线宿主页 |
| `src/web/` | 独立离线筛选页面，复用桌面规则编辑器、筛选与歌单导出逻辑 |
| `scripts/` | 命令行入口、语法检查、离线网页构建及 Windows 打包脚本 |
| `test/` | Node 测试文件，以实际存在的 `*.test.mjs` 为准 |
| `docs/` | 开发与架构说明 |
| `package.json`、`package-lock.json` | 命令、依赖版本与锁定清单 |
| `node_modules/` | 安装生成的开发依赖，不放业务源码或用户文件 |

详细职责、数据流与路径规则见 [架构说明](docs/架构说明.md)。交付目录的备份方式见 [目录与备份](../文档/目录与备份.md)。

## 开发命令

在 Windows 上安装 Node.js 22.12 或更高版本及 npm，在仓库根目录打开 PowerShell。如果已在 `源码/` 目录，请跳过第一行。首次安装依赖和下载 Electron 需要联网。

```powershell
cd 源码
npm ci
npm run viewer
npm start
```

以下命令均在 `源码/` 目录执行。若 Electron 运行时自动下载失败，可在同一个 PowerShell 终端执行 `./scripts/prepare-runtime.ps1`，通过官方发布文件和包内校验值准备运行时，再执行 `npm start` 或 `npm run package`。

| 命令 | 用途 |
| --- | --- |
| `npm start` | 使用 Electron 启动源码版本 |
| `npm run viewer` | 校验并准备约 77 MiB 的 ArcViewer 组件到上一级 `程序/resources/ArcViewer/`。打包前自动运行，已有完整组件时无需联网 |
| `npm test` | 执行 `test/*.test.mjs` 中的 Node 测试 |
| `npm run check` | 检查 `src`、`scripts`、`test` 下 JS/CJS/MJS 的语法 |
| `node scripts/cli.mjs --help` | 查看离线筛选、导出与批处理参数 |
| `npm run web` | 在本地生成单文件 `dist/BeatSpider.html` |
| `npm run package` | 生成 Windows x64 Electron 应用，并复制到上一级 `程序/` |
| `powershell -File scripts/build-launcher.ps1` | 使用 Windows .NET Framework C# 编译器，将 `launcher.cs` 编译为上一级 `启动新版.exe` |
| `./scripts/install-legacy-tools.ps1` | 从原作者的发布页获取兼容工具和演示配置，补齐 `程序/兼容工具/` |

首次准备 3D 组件需联网，也可以使用 `npm run viewer -- "已有组件目录"` 从本地复制已验证的同版本文件。校验值保存在 `src/desktop/arc-assets.json`。上游网页更新后，如校验失败，请使用对应版本的备份。缺少组件仍可通过 `npm start` 使用轻量预览。

打包会更新 `程序/` 中的新版本文件，应先关闭正在运行的新版程序。根目录启动器需要单独运行 `scripts/build-launcher.ps1` 构建；该脚本要求 Windows 的 .NET Framework 4.x C# 编译器。原版兼容工具不由这两个脚本复制，完整交付时应保留。

开发启动的数据写到上一级 `开发数据/`，打包应用的数据写到 `用户数据/`；Electron 的界面存储均单独放在对应目录下的 `界面状态/`。开发模式仍会使用引擎的歌曲输出默认值，测试运行时应先确认输出目录，使用独立样例与临时目录。

## 离线筛选

双击发布页下载的 `BeatSpider.html`，或从源码运行 `npm run web` 后打开生成的 HTML。页面在浏览器本机处理文件。可以先点「试筛 4 首示例」，再选择自己的元数据 JSON，编辑条件或导入筛选方案，核对结果后导出 `.bplist`。网页支持最多 8 MiB、10,000 条元数据。

需要批量处理完整 `.bssnap` 快照或导出 Hash 清单时，可以在 `源码/` 使用 Node.js 运行命令行。筛选、导出和批处理示例见 [CLI 使用说明](CLI.md)。
