# MXU

**MXU** 是一个基于 [MaaFramework PI V2](https://github.com/MaaXYZ/MaaFramework/blob/main/docs/zh_cn/3.3-ProjectInterfaceV2%E5%8D%8F%E8%AE%AE.md) 协议的通用 GUI 客户端，使用 Tauri + React + TypeScript 构建。

MXU 读取项目的 `interface.json`（`interface_version: 2`），按项目声明加载任务、控制器、资源和翻译，为 MaaFramework 生态中的自动化项目提供图形界面。

## ✨ 特性

> [!TIP]
>
> MXU 已适配最新最潮的 PI v2.12.0 协议！

- 📋 **任务管理** - 可视化配置任务列表，支持拖拽排序
- 🔧 **多实例支持** - 同时管理多个独立运行的实例（标签页多开）
- 🎮 **多控制器类型** - 支持 `Adb`、`IOS`、`Win32`、`MacOS`、`Linux`、`PlayCover`、`Gamepad`、`Custom`，可用类型取决于主机系统和 MaaFramework 版本
- 🌍 **国际化** - 界面内置多种语言，自动加载 `interface.json` 中的翻译
- 🎨 **明暗主题** - 支持浅色、深色和跟随系统
- 📱 **实时截图** - 显示设备实时画面，可自定义帧率
- 📝 **运行日志与历史** - 查看任务执行日志、Agent 输出和各实例的运行历史
- ⏰ **定时任务** - 支持配置定时执行策略
- 🔄 **自动更新** - 桌面端通过 MirrorChyan 检查项目更新，可根据项目配置从 MirrorChyan 或 GitHub 下载
- 🤖 **Agent 支持** - 支持 MaaAgentClient 实现自定义识别器和动作
- 🌐 **Web UI（测试版）** - 用浏览器查看和操作正在运行的 MXU 实例，支持本机和可选的局域网访问

## 🚀 快速开始

### 下载与部署

从 [MXU Releases](https://github.com/MaaXYZ/MXU/releases) 下载与操作系统和 CPU 架构匹配的压缩包（`x86_64` 或 `aarch64`，Apple 芯片选 `aarch64`）。发布包不包含 MaaFramework 运行库或项目资源。

| 平台    | 发布包               | 启动方式       |
| ------- | -------------------- | -------------- |
| Windows | `MXU-win-*.zip`      | `mxu.exe`      |
| Linux   | `MXU-linux-*.tar.gz` | `./mxu`        |
| macOS   | `MXU-macos-*.tar.gz` | 双击 `mxu.app` |

Windows 依赖 WebView2，系统运行时不可用时 MXU 会尝试下载独立运行时。Linux 需要发行版提供的 WebKitGTK 4.1 运行库。

1. 从 [MaaFramework Releases](https://github.com/MaaXYZ/MaaFramework/releases) 下载同平台、同架构的运行库，将同一压缩包中 `bin/` 的**全部内容**复制到项目的 `maafw/`，不要保留一层 `bin/`。基础版本要求是 `v5.12.1`，但个别控制器的最低要求更高，例如 `IOS` 需要 `v5.16.0`，`Custom` 需要 `v6.0.0`。
2. 把项目的 `interface.json` 和它引用的文件放到项目目录，保持相对路径不变。编写项目时可以参考 MaaFramework 的 [`interface.json` 示例](https://github.com/MaaXYZ/MaaFramework/blob/main/sample/interface.json)。

准备好后，目录结构如下（启动文件按平台三选一，资源目录名以项目配置为准）。

```text
your-project/
├── mxu.exe (Windows) / mxu (Linux) / mxu.app (macOS)
├── maafw/
│   ├── MaaFramework.dll / libMaaFramework.so / libMaaFramework.dylib
│   └── … 同一 SDK 中 bin/ 的其他文件
├── interface.json
└── resource/
```

> [!IMPORTANT]
> macOS 独立部署时，请将 `mxu.app` 与 `interface.json`、`maafw/` 和项目资源放在同一目录，不要只把应用包移到“应用程序”目录。若把 MXU 嵌入其他 `.app`，请参考 [macOS 宿主应用部署](https://github.com/MaaXYZ/MXU/blob/main/docs/macos-deployment.md)。应用内更新不会覆盖 `.app` 包内文件。

项目要启用自动更新检查，需在 `interface.json` 中设置 `mirrorchyan_rid` 和 `version`。要使用 GitHub 作为备用下载源，还需设置 `github`。

### 命令行参数

MXU 支持以下启动参数：

| 参数                                  | 功能                   | 说明                                                                                                                                                        |
| ------------------------------------- | ---------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `-h` / `--help`                       | 显示帮助信息           | 输出 MXU 当前支持的命令行参数说明并退出，不启动图形界面。                                                                                                   |
| `--autostart`                         | 标记为“开机自启动”启动 | 进入开机自启动模式，并触发自动执行逻辑。该参数主要由 MXU 创建的系统自启动任务自动传入，通常无需手动设置。                                                   |
| `-i <实例名>` / `--instance <实例名>` | 指定要自动启动的实例   | 仅在 `--autostart` 模式下生效。若指定的实例名存在，则优先使用该实例，而不是设置中配置的默认自动执行实例。也支持 `-i=<实例名>`、`--instance=<实例名>` 写法。 |
| `-q` / `--quit-after-run`             | 自动执行完成后退出程序 | 仅当本次启动实际触发了自动执行时生效。也适用于已启用“手动启动时也自动执行”的手动启动。                                                                      |

Windows PowerShell 示例

```powershell
# 查看命令行帮助
.\mxu.exe --help

# 以开机自启动模式运行指定实例，自动执行结束后退出
.\mxu.exe --autostart --instance "日常任务" --quit-after-run
```

Linux 可用 `./mxu --help`。macOS 从命令行传入参数时，直接调用应用包内的可执行文件，例如 `./mxu.app/Contents/MacOS/mxu --help`。

### Web UI（测试版）

保持 MXU 桌面端运行后，可以在同一台机器的浏览器打开 `http://127.0.0.1:12701`。如果端口已被占用或手动修改过，以桌面端 **设置 → Web 服务** 显示的地址为准。

如需从其他设备访问，在该设置页打开“允许局域网访问”，重启 MXU 后使用显示的局域网地址。Web UI 没有登录验证，请只在可信局域网内开启访问。检查更新仍需在桌面端操作。

### 用户文件

用户配置保存在 `config/`，调试日志保存在 `debug/`。Windows 和 Linux 上这两个目录位于可执行文件旁，macOS 上位于 `~/Library/Application Support/MXU/` 下。可在桌面端的 **设置 → 调试** 直接打开。

## 📖 开发调试

### 🧭 开发说明

MXU 在很大程度上属于 **vibe coding**：开发与产品决策主要由维护者的直觉、审美与真实使用场景驱动，在主观判断下保持体验一致，而不是先锁定一份长期冻结的技术蓝图或与外部共识逐条对齐。由此，仓库整体是**产品导向**而非技术导向——优先级放在**用户体验**与**运行稳定性**上；实现方式、工程「潮流」或技术细节并非讨论焦点。

关于贡献与合并预期，请事先了解：

- **缺陷修复**：欢迎直接提交 Pull Request；聚焦问题、范围清晰的修复通常更易审阅与合入。
- **新功能、重构或行为/交互层面的较大改动**：维护者会按产品方向与一致性独立判断，**不保证接受**。若未经事先沟通就投入大量开发，存在合入被拒的可能。
- **小众与极客向功能**：仅服务于极少数场景、或需要大量背景知识才能理解的价值主张，**大概率不会通过**。维护者优先面向大多数用户保持界面清晰；每多一个入口、开关或选项，都会抬高学习与决策成本，因此会刻意控制功能暴露面。
- **建议流程**：若计划增加能力或调整架构/交互，请先提交 **Issue** 说明动机、用户场景与拟定方案，与维护者对齐设计后再实现，以减少无效劳动与预期落差。

_说白了就是：怎么写、合什么，主要看维护者顺不顺眼、普通用户会不会多背一层菜单；不是堆技术秀肌肉，也没法照单全收所有点子。想上大改动先开个 Issue 对一下，比闷头做完被拒省心。_

感谢配合与理解。

### 安装依赖

- **Node.js** 使用 Vite 7 支持的版本，即 `20.19.0` 及以上的 20.x，或 `22.12.0` 及以上版本。
- **pnpm** 使用 [`package.json`](https://github.com/MaaXYZ/MXU/blob/main/package.json) 中 `packageManager` 指定的版本。可以用 Corepack，也可以通过 npm 安装对应版本。
- **Rust** 使用 [rustup](https://rustup.rs/) 安装 stable 工具链，与 CI 一致。

按 [Tauri 2 平台依赖](https://v2.tauri.app/start/prerequisites/) 安装 Windows 的 C++ 构建工具和 WebView2、macOS 的 Xcode 命令行工具或 Linux 的系统依赖。Ubuntu 上可参考 [构建工作流](https://github.com/MaaXYZ/MXU/blob/main/.github/workflows/build.yml) 中的 Linux 依赖安装步骤。

在仓库根目录安装项目依赖。

```bash
pnpm install --frozen-lockfile
```

### 开发调试

```bash
pnpm tauri dev
```

启动前端开发服务器和 Tauri 桌面应用，支持热重载。需要加载实际项目时，将 `interface.json`、资源和 `maafw/` 按快速开始中的目录结构放到调试可执行文件旁，默认是 `src-tauri/target/debug/`。

### 本地检查

```bash
pnpm test
pnpm format:check
```

### 生产构建

```bash
# Windows / Linux
pnpm tauri build --no-bundle

# macOS 应用包
pnpm tauri build --bundles app
```

默认构建产物位于 `src-tauri/target/release/`，macOS 应用包位于 `src-tauri/target/release/bundle/macos/mxu.app`。若使用 `--target <目标三元组>`，对应产物位于 `src-tauri/target/<目标三元组>/release/` 下。

## 🤝 相关项目

- [MaaFramework](https://github.com/MaaXYZ/MaaFramework) - 基于图像识别的自动化黑盒测试框架

## 📄 License

[GNU Affero General Public License v3.0](LICENSE)

## ❤️ 鸣谢

感谢以下开发者对 MXU 作出的贡献：

[![贡献者](https://contrib.rocks/image?repo=MaaXYZ/MXU&max=1000)](https://github.com/MaaXYZ/MXU/graphs/contributors)

## ☕ 赞助

<!-- markdownlint-disable MD033 MD045 -->
<a href="https://afdian.com/a/misteo">
  <img width="200" src="https://pic1.afdiancdn.com/static/img/welcome/button-sponsorme.png">
</a>
<!-- markdownlint-enable MD033 MD045 -->
