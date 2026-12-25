# gh-desktop-cn

**GitHub Desktop 中文补丁** —— 一个不改客户端安装文件、不跟着客户端版本走的汉化方案。

它不是网页汉化脚本，也不是把 `app.asar` 拆开改字符串的硬补丁。启动器带调试端口拉起客户端，一个独立的注入器进程通过 CDP 把翻译脚本送进渲染页面；界面文字由**远程仓库里的词典**决定。GitHub Desktop 升级、界面改版、翻译有错，改词典就够了，补丁和客户端都不用重装。

> 非官方项目，与 GitHub, Inc. 无关。仅翻译界面文字，不修改、不上传任何仓库/账号数据。

---

## 为什么能"实时更新、不依赖自身版本"

| 变化 | 传统 asar 补丁 | 本补丁 |
|---|---|---|
| GitHub Desktop 升级 | 整个 `app-<版本>` 目录被替换，补丁丢失，必须重新打 | 注入器在 `%LOCALAPPDATA%`，与客户端目录无关；启动器重跑一次即可认新版本 |
| GitHub 界面改版 / 出现新文案 | 要发新版补丁 | 往 `dict/zh-CN.json` 加词条并 push |
| 译法写错 | 要发新版补丁 | 改词典，客户端到检查周期自动拉取 |
| 断网 | —— | 用本地缓存词典，再不行退回内置词典 |

三处解耦：

1. **注入解耦**：不写 `app.asar`。启动器用 `--remote-debugging-port=9222` 启动 Electron 客户端，`src/injector.mjs` 通过 CDP 的 `Page.addScriptToEvaluateOnNewDocument` / `Runtime.evaluate` 注入翻译脚本，并每 15 秒补一次新页面。
2. **词典解耦**：注入器从 `dictUrl`（默认 `api.github.com` 的 contents 端点）拉取词典，带 ETag、本地缓存与多源回退，默认每 6 小时检查一次。国内网络下 `github.com` / `raw.githubusercontent.com` 的 TLS 握手常被重置，API 域名更稳定；`dictFallbackUrls` 按序作为备用源，最后退回内置词典。
3. **版本解耦**：安装器把客户端版本写进 `client-version.txt`，词典支持 `groups[].versionRange`，运行时只加载匹配的版本分组。老界面、新界面可以共存于同一份词典。

### 为什么不用 `NODE_OPTIONS=--require`

早期版本用启动层注入，实机验证时 GitHub Desktop 4.0.1 明确报 `Most NODE_OPTIONs are not supported in packaged apps`：Electron 打包应用会丢掉 `NODE_OPTIONS`，汉化脚本根本没进进程。CDP 是唯一在不改安装目录的前提下稳定进渲染进程的通道，所以 0.2.0 起改为现在的方案。另外 `ELECTRON_RUN_AS_NODE` 若被继承，Electron 会被当成 Node 跑并静默退出，启动器会主动清掉它。

---

## 工作原理

```
桌面快捷方式 / launch.vbs
        │  清 ELECTRON_RUN_AS_NODE、NODE_OPTIONS
        ├─ GitHubDesktop.exe --remote-debugging-port=9222
        └─ 3 秒后 node src/injector.mjs（隐藏窗口）
                     │
                     ├─ 词典：api.github.com → raw → jsDelivr → 缓存 → 内置
                     └─ CDP /json/list → 连 page 的 WebSocket
                              │  Page.addScriptToEvaluateOnNewDocument
                              │  Runtime.evaluate
                              ▼
渲染进程页面
  (function(){ var module; ...translator.js... })()   ← 屏蔽 UMD 的 CommonJS 分支
        ▼
translator.js
  ├─ 精确词条（含整句） / 短语 / 正则 三层匹配
  ├─ MutationObserver 跟随 React 局部刷新实时重译
  ├─ 翻译 placeholder / aria-label / title
  └─ 跳过代码块、输入框、可编辑区、Markdown、用户内容区
```

渲染进程里可能残留 `module`，会让 translator.js 的 UMD 分支把 API 写进 `module.exports` 而不是 `globalThis.GhCnTranslator`，表现为"注入成功但没翻译"。注入脚本外层用 `var module;` 屏蔽掉它。

客户端把被改过的文本改回英文时，`characterData` 变更会被观察者捕获并重新翻译；改属性会触发的循环由值缓存挡住。所有异常都被吞掉，最坏情况只是界面保持英文，不影响 GitHub Desktop 启动、登录、提交和同步。

---

## 快速开始

要求：Windows、已安装 [GitHub Desktop](https://desktop.github.com/)、Node.js 20+（注入器需要内置 WebSocket；运行客户端本身不需要 Node）。

```powershell
# 1. 自检（可选，无需安装依赖）
node tools/check.mjs

# 2. 安装
powershell -ExecutionPolicy Bypass -File .\tools\install.ps1
```

安装器会：定位 `app-<版本>\GitHubDesktop.exe` 与 `node.exe`、把 `src/` 与 `dict/` 复制到 `%LOCALAPPDATA%\gh-desktop-cn\patch`、写 `config.json` 与 `client-version.txt`、生成静默启动器 `launch.vbs` / `launch.cmd`。默认还会备份并改写桌面快捷方式（可用 `-NoShortcut` 跳过）。

**完全退出 GitHub Desktop 后**，从桌面快捷方式或 `launch.vbs` 启动。欢迎页应显示「开始使用」「你的仓库」「从互联网克隆仓库…」，打开任一仓库后 `Changes` 为「更改」、`Current Branch` 为「当前分支」。

常用参数：

```powershell
# 客户端装在非默认位置 / 指定 node
.\tools\install.ps1 -DesktopExe 'D:\Apps\GitHubDesktop\app-4.0.1\GitHubDesktop.exe' -NodeExe 'D:\nodejs\node.exe'

# 用自己 fork 的词典 / 国内 CDN
.\tools\install.ps1 -DictUrl 'https://cdn.jsdelivr.net/gh/yy123qiuqiu/gh-desktop-cn@main/dict/zh-CN.json'

# 端口被占用时换一个
.\tools\install.ps1 -DebugPort 9333
```

卸载：

```powershell
powershell -ExecutionPolicy Bypass -File .\tools\uninstall.ps1
```

卸载会停掉注入器、恢复原始快捷方式、删掉 `patch/` 与配置，但保留词典缓存和日志。

---

## 配置

`%LOCALAPPDATA%\gh-desktop-cn\config.json`

| 字段 | 默认 | 说明 |
|---|---|---|
| `enabled` | `true` | 设为 `false` 即临时关闭汉化，不用卸载 |
| `debugPort` | `9222` | CDP 调试端口，需与启动器一致 |
| `dictUrl` | 本仓库 API contents 地址 | 主词典源；走 `api.github.com`，匿名限额 60 次/小时，6 小时查一次足够 |
| `dictFallbackUrls` | raw、jsDelivr | 主源失败时按序尝试 |
| `checkIntervalHours` | `6` | 词典检查周期；内部钳制到 500 小时以内，避免 `setInterval` 32 位溢出 |
| `logLevel` | `info` | `silent` / `warn` / `info` |

日志：`injector.log`；词典缓存：`dict-cache.json`；缓存元信息（检查时间、ETag）：`dict-meta.json`；客户端版本：`client-version.txt`。日志超过 512 KiB 会滚写。想立刻拉新词典，删掉 `dict-cache.json` 与 `dict-meta.json` 后重启即可。

---

## 词典

`dict/zh-CN.json` 是唯一需要维护的文件，格式见 [dict/schema.md](dict/schema.md)。核心结构：

```jsonc
{
  "schema": 1,
  "static": { "Current Branch": "当前分支", "Let's get started!": "开始使用" },
  "phrases": { "Pull Request": "拉取请求" },     // 短文案内的词边界替换
  "attributes": { "placeholder": { "Filter": "筛选" } },
  "regex": [{ "pattern": "^(\\d+) days? ago$", "replace": "$1 天前" }],
  "groups": [
    { "name": "3.x", "versionRange": ">=3.0", "static": { "Preview": "预览" } }
  ],
  "excludeSelectors": [".markdown-body", ".diff-content"]
}
```

匹配优先级是**精确词条 → 正则**，且含中文的文本不再处理。局部短语替换默认关闭（`allowPartialPhrases: false`），避免把 `Clone a repository…` 改成半中半英的「克隆 a repository…」；动态文案用正则、多节点拼接的界面文案由翻译器按整段合并查词典。当前词典共 1190 条静态词条、48 条正则规则，覆盖菜单栏、选项各标签页、克隆/新建仓库、分支与仓库下拉、关于窗口等二级界面的按钮与文案。

新增词条的流程：改 JSON → `node tools/check.mjs` → push。客户端最多 6 小时后自动生效，无需用户做任何操作。

**有意不做的事**：不翻译仓库名、用户名、分支名、提交信息、代码、评论、README；不整页机翻；不拦截网络请求；不读取凭据；不上报任何统计。词典里 `maxTextLength`（400）和 `phraseMaxLength`（60）就是为了防止长文本被误改。觉得某处不该翻，往 `excludeSelectors` 加一条选择器即可，同样是改词典、不用发版。

---

## 发布到自己的 GitHub

```powershell
# 走 Git Data API，国内网络不稳定时比 git push 可靠
node tools/push-via-api.mjs --token <你的 GitHub Token> --owner <你的用户名> --repo gh-desktop-cn

# 或传统的 git push 方式
.\tools\publish.ps1 -Token <你的 GitHub Token>
```

Token 需要 `repo` 权限（若要推 `.github/workflows/`，还需要 `workflow`）。脚本不会把 Token 写进 `.git/config` 或任何仓库文件。

之后词典地址变为（用 API 端点，国内网络下比 raw 稳定）：

```
https://api.github.com/repos/yy123qiuqiu/gh-desktop-cn/contents/dict/zh-CN.json?ref=main
```

请求时会带 `Accept: application/vnd.github.raw`，直接拿到词典原文而不是 base64 包裹的 JSON。若 API 触发限流，会自动依次尝试 `dictFallbackUrls` 里的 raw 与 jsDelivr 地址。

---

## 目录

```
gh-desktop-cn/
├─ src/
│  ├─ injector.mjs      CDP 守护注入器、词典拉取与缓存
│  └─ translator.js     纯翻译逻辑（UMD，可被自检直接 require）
├─ dict/
│  ├─ zh-CN.json        词典（唯一需要随 GitHub 界面更新的文件）
│  └─ schema.md         词典格式说明
├─ tools/
│  ├─ install.ps1       安装
│  ├─ uninstall.ps1     卸载、停注入器、恢复快捷方式
│  ├─ check.mjs         自检 + 模拟 DOM / CDP 注入冒烟测试
│  ├─ push-via-api.mjs  整仓推送（Git Data API）
│  └─ publish.ps1       一键发布到 GitHub（git push 方式）
├─ .github/workflows/validate.yml
├─ package.json
└─ README.md
```

---

## 排查

| 现象 | 处理 |
|---|---|
| 双击后程序一闪而过 / 没反应 | 启动器会清 `ELECTRON_RUN_AS_NODE`；若手动启动，先清掉该变量与 `NODE_OPTIONS` |
| 界面仍是英文 | 确认是从快捷方式/`launch.vbs` 启动（带调试端口）；看 `injector.log` 有没有「已注入页面」 |
| `等待 CDP 调试端口超时` | 客户端没带 `--remote-debugging-port=9222` 启动，或端口被占用；用 `-DebugPort` 换端口重装 |
| `注入失败 / CDP timeout` | 端口上不是 Electron 的 page 目标；`http://127.0.0.1:9222/json/list` 应能看到 `type: page` |
| 少数地方没翻译 / 半中半英 | 词典缺整句词条，补 `static`；开 `logLevel: "info"` 看词典来源 |
| 词典更新没生效 | 删 `dict-cache.json` 与 `dict-meta.json` 后重启，或调小 `checkIntervalHours` |
| 想临时切回英文 | `config.json` 设 `enabled: false`，重启客户端 |
| 升级客户端后失效 | 官方安装程序可能重置快捷方式，重新跑一次 `install.ps1` |
| 某处被误翻译 | 往 `excludeSelectors` 加选择器，或删掉对应 `phrases` 条目 |

---

## 许可与说明

MIT。本项目仅做界面文字替换，不包含 GitHub Desktop 的任何代码或资源；使用时请遵守 GitHub 的服务条款。词典条目由社区维护，可能随 GitHub Desktop 版本变化而需要补充。
