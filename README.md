# 电脑屏幕 · pc-screen

Aurabot V2（API 3）模块：让大肥鱼**只读地看主人 Windows 电脑的屏幕**。

- 支持多显示器（主显示器优先）
- 可以按间隔自动读屏，并主动在主人 QQ 私聊里说一句
- 也可以在主人私聊里随时用 `/读屏幕` 或工具 `pc_screen_look` 看
- `detail: true` 可精读屏幕上的文字（代码、文档、报错）
- `recent: 1~3` 可回看最近缓存的几屏，不重新截图
- 只读：不能点击、输入、返回坐标，也不能操作电脑

已在 **Aurabot 2.0.0-beta.62** 上实测：`pc_screen_look` 返回了真实的双屏画面描述。

## 安装

要求：Windows 10/11（自带 PowerShell + .NET）、Aurabot V2（API 3）。

1. 把本仓库放到 Aurabot V2 的用户模块目录，文件夹名用 `pc-screen`：

   ```powershell
   $dir = "$env:USERPROFILE\.dsh\plugins-data\aurabot\v2\data\modules\pc-screen"
   # 这个目录已存在时先备份它，再克隆
   git clone https://github.com/Flash-Walker/aurabot-pc-screen.git $dir
   ```

   或者手工下载后，把包含 `package.json`、`index.mjs`、`capture.ps1` 的这一层文件夹复制成
   `%USERPROFILE%\.dsh\plugins-data\aurabot\v2\data\modules\pc-screen`。

2. 打开 Aurabot 面板 →「已安装」→「自己写的」里找到 **电脑屏幕（pc-screen）** → 打开开关。
   没看到就点「重新检查」；仍没有就重启 DSH。

3. 默认只装有工具，**定时读屏开关是关的**。在主人私聊里对她说：

   ```text
   现在给你权限，允许你读我的屏幕
   ```

   （想关掉就说「收回读屏权限」或「停止读屏」。也可以直接在模块设置里打开「读屏开关」。）

## 怎么用

### 在 QQ 里说

| 话术 | 效果 |
|---|---|
| `现在给你权限，允许你读我的屏幕` | 打开定时读屏，马上看一次；以后按配置的间隔看 |
| `现在给你权限，每 10 分钟读我的屏幕` | 同上，并把间隔改为 10 分钟（只支持下面列出的档位） |
| `收回读屏权限` / `停止读屏` | 关闭定时读屏 |
| `/读屏幕` | 立刻看一次，回一句不超过 50 字的描述 |

支持的间隔档位：`10秒 / 30秒 / 1分钟 / 5分钟 / 10分钟 / 30分钟 / 1小时 / 3小时 / 6小时 / 9小时`。
口令里写了不支持的间隔，会按当前设置的间隔执行并告诉她。想改口令触发词，可以改 `index.mjs` 里的 `START_RE` / `STOP_RE`。

### 工具 `pc_screen_look`

只出现在**主人私聊**（authority ≥ 5）里，其他会话/人看不到也调不到。

| 参数 | 说明 |
|---|---|
| （不传） | 用一句不超过 50 字的话概括现在在做什么 |
| `question: string` | 想重点看什么，例如“帮我看看这个报错” |
| `detail: boolean` | 精读屏幕文字（不受 50 字限制）；会复用 3 分钟内的刚看过的画面，不重复截图 |
| `recent: 1~3` | 回看最近缓存的 N 张截图（按配置的保留数量封顶），不重新截图 |

她问“刚才屏幕上是什么”时会自动用 `recent`；让她读报错原文时会用 `detail: true`。

### 模块设置

| 配置项 | 默认 | 说明 |
|---|---|---|
| 读屏开关 (`enabled`) | 关 | 打开后按间隔自动看屏幕并主动发一句 |
| 读屏间隔 (`interval`) | 5 分钟 | 见上面的档位 |
| 保留最近几张截图 (`keep`) | 3 | 1–20；越大越具体，token 也越贵 |

自动读屏还会在安静时段跳过：默认 **1:00–8:00**（如果全局配置里有 `group.quietHours` 会按它走）。
锁屏／全黑时会直接跳过，不会乱说“看到了什么”。

## 权限与隐私（请先读）

- 截图会交给 **Aurabot 配置的模型** 和 `ctx.think` 做视觉描述——也就是说，屏幕上的内容会发给你配置的模型服务商。别在你不希望被模型看到的屏幕上用。
- 截图保存在本机模块数据目录的 `shots/` 下，按 `keep` 只保留最近几份；`shots.json` 是索引。
- 模块通过 Windows PowerShell 运行 `capture.ps1`（PowerShell + System.Drawing）截图，因此 `package.json` 声明了 `filesystem` 和 `process` 能力。
- 模块本身**不发起任何网络请求**；`ctx.ask` / `ctx.think` / `sendPrivateMessage` 都由 Aurabot 宿主完成。
- 只有**主人私聊**（authority ≥ 5）可以开定时读屏、用 `/读屏幕` 或工具。群聊和别人的私聊没有这个工具。
- 只读：不模拟鼠标键盘、不返回坐标。

## 文件

- `index.mjs`：Aurabot V2 API 3 模块入口（config / tool / command / middleware / prompt section / timer）
- `capture.ps1`：Windows 截图脚本（多显示器、锁屏检测、small/detail 两档 JPEG）
- `package.json`：模块清单
- `LICENSE`：MIT

## 已知限制

- 只支持 Windows。
- 锁屏或输入桌面不可访问时看不到；黑屏会当作锁屏跳过。
- 没有 OCR 依赖，读文字靠支持视觉的模型。
- 预览图默认最长边 1280，精读图 2000。

## License

[MIT](./LICENSE)

最初为大肥鱼的自用 Aurabot V1 模块，后移植到 Aurabot V2 API 3。
