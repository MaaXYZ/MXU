# MXU

**MXU** 是一个基于 [MaaFramework PI V2](https://github.com/MaaXYZ/MaaFramework/blob/main/docs/zh_cn/3.3-ProjectInterfaceV2%E5%8D%8F%E8%AE%AE.md) 协议的通用 GUI 客户端，使用 Tauri + React + TypeScript 构建。

它可以解析任何符合 PI V2 标准的 `interface.json` 文件，为 MaaFramework 生态中的自动化项目提供开箱即用的图形界面。

## ✨ 特性

> [!TIP]
>
> MXU 已适配最新最潮的 PI v2.13.0 协议！

- 📋 **任务管理** - 可视化配置任务列表，支持拖拽排序
- 🔧 **多实例支持** - 同时管理多个独立运行的实例（标签页多开）
- 🎮 **多控制器类型** - 支持 Adb、HarmonyOS、Win32、Win32ChildSession、MacOS、Linux、Browser、PlayCover、Gamepad、IOS、Custom
- 🌍 **国际化** - 界面内置多种语言，自动加载 `interface.json` 中的翻译
- 🎨 **明暗主题** - 支持 Light/Dark 主题切换
- 📱 **实时截图** - 显示设备实时画面，可自定义帧率
- 📝 **运行日志** - 查看任务执行日志和 Agent 输出
- ⏰ **定时任务** - 支持配置定时执行策略
- 🔄 **自动更新** - 支持 MirrorChyan 和 GitHub 自动下载更新
- 🤖 **Agent 支持** - 支持 MaaAgentClient 实现自定义识别器和动作
- 🌐 **Web UI** - 用浏览器查看和操作正在运行的 MXU 实例，支持本机和局域网访问

## 🚀 快速开始

### 依赖文件

[MXU Releases](https://github.com/MistEO/MXU/releases) 中提供了 Windows/Linux 单可执行文件和 macOS 应用包（`mxu.app`），您需要配置以下依赖：

- [MaaFramework](https://github.com/MaaXYZ/MaaFramework/releases) 运行库 ( >= `v5.12.1` ) ，将压缩包中的 `bin` 文件夹内容解压到 `maafw` 文件夹中
- [interface.json](https://github.com/MaaXYZ/MaaFramework/blob/main/sample/interface.json) 及相关资源文件，请参考 [PI 协议文档](https://github.com/MaaXYZ/MaaFramework/blob/main/docs/zh_cn/3.3-ProjectInterfaceV2%E5%8D%8F%E8%AE%AE.md) 编写

目录结构如下

```text
your-project/
├── mxu.exe (Windows) / mxu (Linux)
├── mxu.app (macOS)
├── maafw/
│   ├── MaaFramework.dll (Windows)
│   ├── MaaToolkit.dll
│   └── ... 其他依赖库
├── interface.json
└── resource/
```

随后运行 `mxu.exe`（Windows）、`./mxu`（Linux）或双击 `mxu.app`（macOS）即可！~

> [!IMPORTANT]
> macOS 请将 `mxu.app` 放在项目目录中，与 `interface.json`、`maafw` 和 `resource` 并列，而不要单独移动到“应用程序”目录。`mxu.app` 需要保持这个目录结构才能找到项目资源；如果使用多个项目，请为每个项目目录各放一份。

### 连接控制器

MXU 按项目的 `interface.json` 显示控制器。选择 `Win32` 控制器后，窗口列表遵循项目配置的 `class_regex` 和 `window_regex`。项目声明 `win32.deferred_binding: true` 时跳过选窗，此时不能同时声明这两个正则。项目可以在连接后通过 Pipeline 的 `BindTarget` 动作切换目标。

使用 PI v2.13 新控制器时，请配套使用 MaaFramework `v6.1.0-rc.1` 或更新的运行库。

- `Win32ChildSession` 仅限 Windows。保留运行库中的 `MaaControllerProvider.exe`，连接时按系统提示授权。控制范围是整个子桌面。
- `HarmonyOS` 通过 HDC 枚举设备，重连时同时匹配 HDC 路径和设备序列号。快捷键仅支持单键。
- `Browser` 按项目声明连接现有页面或启动独立浏览器。项目未指定 Endpoint 地址时由用户填写。浏览器程序路径和用户数据目录仅可在桌面端配置。
- Linux 的 `Weston` 截图使用所选合成器的 socket，搭配 `Wlr` 输入时共用此路径。macOS 支持项目指定的 `Gesture` 输入。

### 通知推送

1. 在桌面端打开「设置 → 通知推送」，添加自己的渠道。可以给渠道命名，发送测试消息后保存。
2. 在每个实例的「添加任务 → 特殊任务」中添加「🔔 通知推送」，在任务卡上多选这个实例要用的渠道。同一实例中的推送任务共用选择。
3. 把推送卡拖到希望收到日志的位置。队列每执行到一张启用的卡，就发送一次当前进度。例如，要在关机前收到日志，把推送卡放在「电脑操作」之前。

默认标题为「MXU 通知推送」。MXU 会自动读取 `interface.json` 的 `name`，有项目名时用它替换标题中的「MXU」。正文包含实例名、任务结果、用时和本轮最近的运行日志。自定义标题和内容在设置中分别开启。新实例默认不选渠道，多个实例并行执行时分别整理日志和投递。详见[队列位置、日志和渠道](docs/notification.md)。

### 命令行参数

MXU 支持以下启动参数：

| 参数                                  | 功能                   | 说明                                                                                                                                                        |
| ------------------------------------- | ---------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `-h` / `--help`                       | 显示帮助信息           | 输出 MXU 当前支持的命令行参数说明并退出，不启动图形界面。                                                                                                   |
| `--autostart`                         | 标记为“开机自启动”启动 | 进入开机自启动模式，并触发自动执行逻辑。该参数主要由 MXU 创建的系统自启动任务自动传入，通常无需手动设置。                                                   |
| `-i <实例名>` / `--instance <实例名>` | 指定要自动启动的实例   | 仅在 `--autostart` 模式下生效。若指定的实例名存在，则优先使用该实例，而不是设置中配置的默认自动执行实例。也支持 `-i=<实例名>`、`--instance=<实例名>` 写法。 |
| `-q` / `--quit-after-run`             | 自动执行完成后退出程序 | 当本次启动实际触发了自动执行后，等待任务结束并自动关闭 MXU，适合配合自启动场景做“一次性后台执行”。                                                          |

示例：

```bash
# 查看命令行帮助
mxu.exe --help

# macOS 命令行启动时直接调用应用包内的可执行文件
./mxu.app/Contents/MacOS/mxu --help

# 使用系统自启动模式，并指定自动执行的实例名
mxu.exe --autostart --instance "日常任务"

# 自动执行完成后自动退出
mxu.exe --autostart -i "日常任务" --quit-after-run
```

### 用户文件

用户配置保存在 `config` 文件夹中，调试日志保存在 `debug` 文件夹中。亦可在 设置 - 调试 中直接打开文件夹。

macOS 上，这两个目录位于 `~/Library/Application Support/MXU/` 下。

## 📖 开发调试

### 🧭 开发说明

MXU 的开发多少有点 **vibe coding** 的味道。我们没有一份一成不变的长期路线图，很多改动都源于日常使用中偶尔冒出来的一句「这里要是能这样就好了」。至于做哪些功能、交互怎么设计，也难免会带上一些维护者个人的直觉和审美。

我们最在意的始终是 **MXU 用起来是否顺手、跑起来是否稳定**。相比于技术方案本身有多漂亮、用了什么时下流行的技术，我们更关心它能给用户带来什么样的实际体验。

如果你也想参与 MXU 的开发，有几件事想提前和大家聊聊。

- **修 Bug**，欢迎直接提 PR。一次集中解决一个问题，改动范围清晰，我们审阅起来更轻松，也更容易合并。
- **加新功能、做重构，或是对现有行为和交互做较大的调整**，建议先开个 Issue，聊聊你的使用场景和实现思路。最终是否合并，还是会由维护者根据产品方向和整体体验来判断。我们也不希望你花了好几个晚上写完代码，才发现大家一开始想的就不太一样。
- **比较小众或偏极客的功能**，如果只有极少数人用得上，或者需要不少背景知识才能理解它的用处，我们通常不会合并。

有时候，给一个功能加个开关只要几行代码。但对每个打开设置页的人来说，都多了一个需要理解和做出选择的选项。

**我们希望 MXU 能让大多数人用得舒服，这有时候意味着，我们需要克制一下自己往里面加东西的冲动。**

**关于 Mirror 酱，也想多说两句。**

Mirror 酱是我们对开源项目可持续发展的一次探索。我们希望通过提供更好的下载和更新体验，让开发者的投入也能获得一定的经济回报。

我们也尽量让不使用 Mirror 酱的用户少受影响。比如，大家仍然可以直接在 MXU 里通过 GitHub 下载更新。

同时，MXU 会有意为 Mirror 酱保留一定的商业化空间，目前也不考虑接入其他镜像源或进一步扩展 GitHub 下载方式。

在 Review PR 时，我们会特别关注相关改动对 Mirror 酱的功能、用户体验及商业模式的影响。也请各位开发者在设计和实现功能时，将这一点纳入考虑，即使改动并未直接涉及 Mirror 酱的相关代码。如果拿不准，欢迎提前开个 Issue 聊聊。

**我们也希望，开源社区能够坦然地讨论开发者的经济回报，并将其作为项目长期发展的一部分来考虑。**

### 安装依赖

**Node.js** (20.x >= 20.19.0，或 >= 22.12.0)

```bash
# macOS (Homebrew)
brew install node

# Windows (winget)
winget install OpenJS.NodeJS
```

**pnpm**（版本以 `package.json` 的 `packageManager` 为准）

```bash
npm install -g pnpm@10.28.0
```

**Rust**（stable 工具链）

```bash
curl --proto '=https' --tlsv1.2 -sSf https://sh.rustup.rs | sh
source $HOME/.cargo/env
```

<!-- markdownlint-disable MD036 -->

**项目依赖**

<!-- markdownlint-enable MD036 -->

```bash
pnpm install
```

### 开发调试

```bash
pnpm tauri dev
```

启动前端开发服务器和 Tauri 桌面应用，支持热重载。

### 生产构建

```bash
pnpm tauri build
```

构建产物位于 `src-tauri/target/release/` 目录。macOS 使用 `pnpm tauri build --bundles app` 生成应用包，位于 `src-tauri/target/release/bundle/macos/mxu.app`。

## 🤝 相关项目

- [MaaFramework](https://github.com/MaaXYZ/MaaFramework) - 基于图像识别的自动化黑盒测试框架

## 📄 License

[GNU Affero General Public License v3.0](LICENSE)

## ❤️ 鸣谢

感谢以下开发者对 MXU 作出的贡献：

[![贡献者](https://contrib.rocks/image?repo=MistEO/MXU&max=1000)](https://github.com/MistEO/MXU/graphs/contributors)

## ☕ 赞助

<!-- markdownlint-disable MD033 MD045 -->
<a href="https://afdian.com/a/misteo">
  <img width="200" src="https://pic1.afdiancdn.com/static/img/welcome/button-sponsorme.png">
</a>
<!-- markdownlint-enable MD033 MD045 -->
