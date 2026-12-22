# BeatSpider Next（新版）

面向 Beat Saber 玩家的中文 Windows 歌曲助手。通过选择来源、按喜好筛选、预览并下载三个步骤，帮助新手找到适合自己的自定义谱面。

## 下载与使用

从 [Releases](https://github.com/burynumb/BeatSpider-Next/releases) 下载 Windows x64 便携版 ZIP，完整解压后双击 `启动新版.exe`。日常运行无需安装 Node.js。

- 在线找歌、谱师搜索、歌单导入、歌曲 ID、数据缓存和排位曲等来源。
- 新手难度方案、歌曲时长、评分、玩法、组件和标签等高级筛选。
- 批量下载、并发队列、失败重试、本地曲库、歌单编辑及导出。
- 兼容旧版筛选配置，独立提供三个原版工具入口。

详细操作见 [使用说明](使用说明.md)，支持范围与外部服务依赖见 [功能对照](文档/功能对照.md)。

## 项目结构

| 路径 | 内容 |
| --- | --- |
| `源码/src/desktop/` | Windows 启动器、Electron 主进程及文件对话框 |
| `源码/src/core/` | 歌曲检索、筛选、下载、ZIP 和歌单处理 |
| `源码/src/renderer/` | 中文界面、样式、资源及交互模块 |
| `源码/test/` | Node.js 后台回归测试 |
| `源码/scripts/` | 检查、打包及原版兼容工具准备脚本 |
| `文档/` | 功能说明、目录整理与验证记录 |

运行时会在交付目录中生成“程序”“歌曲”“用户数据”等目录，具体位置见 [目录与备份](文档/目录与备份.md)。

## 开发和打包

在 Windows 的 PowerShell 中执行以下命令。需要支持 Electron 与项目依赖的 Node.js 版本（22.12 或更新版本）。

```powershell
cd 源码
npm ci
npm test
npm run check
npm start
```

打包便携版需要 Electron 运行时和 Windows .NET Framework C# 编译器。

```powershell
npm run package
./scripts/build-launcher.ps1
./scripts/install-legacy-tools.ps1
```

如 Electron 自动下载失败，可运行 `./scripts/prepare-runtime.ps1` 后重试。详见 [源码开发说明](源码/README.md)。

## 原版与许可证

BeatSpider Next 是独立实现，使用 MPL-2.0 许可证。向原作者 WGzeyu 致谢。原版工具来自其公开发布的 [BeatSpider](https://github.com/WGzeyu/BeatSpider) 与 [Beat Saber Song Folder Manager](https://github.com/WGzeyu/Beat-Saber-Song-Folder-Manager) 项目，其各自许可证与来源见 [第三方组件](文档/第三方组件.md)。
