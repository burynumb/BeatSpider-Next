# BeatSpider Next（新版）

面向 Beat Saber 玩家的中文 Windows 歌曲助手。在“发现歌曲”中同时选择来源和筛选条件，再预览并下载喜欢的自定义谱面。

**v4.3.0 为预发行版，部分新增功能仍不稳定。** 升级前请备份用户数据、歌单和歌曲库。需要稳定版本时，可以继续使用 [v4.2.0](https://github.com/burynumb/BeatSpider-Next/releases/tag/v4.2.0)。

## 下载与使用

在 [v4.3.0 发布页](https://github.com/burynumb/BeatSpider-Next/releases/tag/v4.3.0) 下载所需文件。

- [Windows x64 便携版](https://github.com/burynumb/BeatSpider-Next/releases/download/v4.3.0/BeatSpider-Next-v4.3.0-Windows-x64.zip) 含兼容工具、使用说明和示例。完整解压到可写目录后，双击 **`启动新版.exe`**。日常运行无需安装 Node.js，也无需下载源码。
- [独立离线网页 BeatSpider.html](https://github.com/burynumb/BeatSpider-Next/releases/download/v4.3.0/BeatSpider.html) 下载后在浏览器中打开，可用本地数据筛选曲目并导出歌单。
- [SHA256SUMS.txt](https://github.com/burynumb/BeatSpider-Next/releases/download/v4.3.0/SHA256SUMS.txt) 提供下载文件的校验值。

**找不到启动器？** GitHub 的 `Source code (zip)`、`Code → Download ZIP` 和 Git 克隆得到的都是源码，不含 `启动新版.exe` 和 `程序/`。可以下载上面的便携版，或按[开发和打包](#开发和打包)中的步骤从源码启动。

### 第一次使用

点首页的 **开始练习**，用 4 首示例体验筛选、选歌和预览导出。想试一次实际保存，可以按[使用说明](使用说明.md)导入便携包里的示例文件。右上角的“使用指南”能带你找到具体按钮。

本版新增组合条件与字段映射、查找续查、歌单版本比较、Hash 文本导出和分块快照。点左下角“部分功能不稳定”查看使用提醒。处理自己的歌单时，建议先另存副本，再核对曲目顺序和版本。

### 便携版需要哪些文件

| 文件或目录 | 用途 |
| --- | --- |
| `启动新版.exe` | 启动同级 `程序/` 目录中的 `BeatSpider新版.exe` |
| `程序/` | 包含主程序、Electron 运行依赖和应用资源。请完整保留，启动时不会自动补齐 |
| `程序/resources/ArcViewer/` | BeatSaver 使用的 3D 谱面预览组件，在本机离线运行 |
| `程序/兼容工具/` | 提供三个原版工具和演示配置，新版主程序可以独立启动 |
| `用户数据/` | 首次启动时创建，保存设置、任务和歌单等个人数据 |
| `歌曲/下载/` | 默认下载位置，存放歌曲 ZIP 或“只解压”生成的歌曲文件夹 |

换电脑时请一并备份已有的歌曲和用户数据，另选的曲库和下载目录也要单独复制。详见[目录与备份](文档/目录与备份.md)。

### 主要功能

- 在线找歌、谱师搜索、歌单导入、歌曲 ID、数据缓存和排位曲等来源。
- 新手难度方案、歌曲时长、评分、玩法、组件和标签等高级筛选。
- 批量下载前默认排除本地已有歌曲，支持并发队列和失败重试。选择“只解压，不保存 ZIP”时，每首歌的文件夹直接放在下载位置。
- 多目录本地曲库自动标出重复歌曲。勾选“仅看重复”可查看每份文件的完整路径，并在资源管理器中定位。
- 在本地曲库点击“游玩预览”，用 ArcViewer 3D 离线查看方块、障碍和场景灯光。支持切换难度、拖动进度和慢放，ZIP 无需手动解压，也可切换到轻量预览。
- 在“我的歌单”集中浏览和搜索本地歌单，支持添加歌单目录、编辑、合并、下载和导出。
- 兼容旧版筛选配置，独立提供三个原版工具入口。

详细操作见 [使用说明](使用说明.md)，支持范围与外部服务依赖见 [功能对照](文档/功能对照.md)。

## 开发参考

v4.3.0 的验证范围与已知限制见 [v4.3.0 验收记录](文档/v4.3.0验收记录.md)。规划见 [项目路线图](文档/项目路线图.md) 和 [新增功能与验收](文档/新增功能与验收.md)，批处理参数见 [命令行说明](源码/CLI.md)。

## 项目结构

| 路径 | 内容 |
| --- | --- |
| `源码/src/desktop/` | Windows 启动器、Electron 主进程及文件对话框 |
| `源码/src/core/` | 歌曲检索、筛选、下载、ZIP 和歌单处理 |
| `源码/src/renderer/` | 中文界面、样式、资源及交互模块 |
| `源码/src/web/` | 独立离线网页和后台筛选任务 |
| `源码/test/` | Node.js 后台回归测试 |
| `源码/scripts/` | 检查、打包及原版兼容工具准备脚本 |
| `文档/` | 功能说明、目录整理与验证记录 |

## 开发和打包

### 从源码启动

在 Windows 上安装 Node.js 22.12 或更高版本及 npm。在仓库根目录打开 PowerShell，首次运行以下命令。

```powershell
cd 源码
npm ci
npm run viewer
npm start
```

后续可在 `源码/` 下直接执行 `npm start`。可用 `npm test` 运行测试，用 `npm run check` 检查语法。

### 构建 Windows x64 便携版

安装依赖后，关闭正在运行的新版程序，在 `源码/` 下执行以下命令。打包需要 Electron 运行时，编译启动器需要 Windows .NET Framework 4.x 的 C# 编译器。

```powershell
# 在仓库根目录生成或更新 程序/
npm run package
# 在仓库根目录生成 启动新版.exe
./scripts/build-launcher.ps1
# 补齐 程序/兼容工具/ 下的原版工具和演示配置
./scripts/install-legacy-tools.ps1
```

如 Electron 自动下载失败，可运行 `./scripts/prepare-runtime.ps1` 后重试。详见 [源码开发说明](源码/README.md)。

## 原版与许可证

BeatSpider Next 是独立实现，使用 MPL-2.0 许可证。向原作者 WGzeyu 致谢。原版工具来自其公开发布的 [BeatSpider](https://github.com/WGzeyu/BeatSpider) 与 [Beat Saber Song Folder Manager](https://github.com/WGzeyu/Beat-Saber-Song-Folder-Manager) 项目，其各自许可证与来源见 [第三方组件](文档/第三方组件.md)。
