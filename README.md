# gh-desktop-cn

**GitHub Desktop 中文补丁** —— 一个不改客户端安装文件、不跟着客户端版本走的汉化方案。

它不是网页汉化脚本，也不是把 `app.asar` 拆开改字符串的硬补丁。它在**启动层**注入一段很小的代码，界面文字由**远程仓库里的词典**决定。GitHub Desktop 升级、GitHub 改版、翻译有错，改词典就够了，补丁和客户端都不用重装。

> 非官方项目，与 GitHub, Inc. 无关。仅翻译界面文字，不修改、不上传任何仓库/账号数据。

---

## 为什么能"实时更新、不依赖自身版本"

| 变化 | 传统 asar 补丁 | 本补丁 |
|---|---|---|
| GitHub Desktop 升级 | 整个 `app-<版本>` 目录被替换，补丁丢失，必须重新打 | 启动器路径不变，`NODE_OPTIONS` 注入照常生效 |
| GitHub 界面改版 / 出现新文案 | 要发新版补丁 | 往 `dict/zh-CN.json` 加词条并 push |
| 译法写错 | 要发新版补丁 | 改词典，客户端下次检查周期自动拉取 |
| 断网 | —— | 用本地缓存词典，再不行退回内置词典 |

三处解耦：

1. **注入解耦**：不写 `app.asar`。启动器设置 `NODE_OPTIONS=--require=<main-hook.js>`，Electron 主进程启动时加载。
2. **词典解耦**：`main-hook.js` 从 `dictUrl`（默认 `api.github.com` 的 contents 端点）拉取词典，带 ETag、本地缓存与多源回退，默认每 6 小时检查一次。国内网络下 `github.com` / `raw.githubusercontent.com` 的 TLS 握手常被重置，API 域名更稳定；`dictFallbackUrls` 按序作为备用源，最后退回内置词典。
3. **版本解耦**：词典支持 `groups[].versionRange`，运行时读取客户端版本，只加载匹配的版本分组。老界面、新界面可以共存于同一份词典。

---

## 工作原理

```
桌面快捷方式 / launch.vbs
        │  设置 NODE_OPTIONS=--require=...main-hook.js
        ▼
GitHubDesktop.exe（Squirrel 启动器，升级后路径不变）
        ▼
Electron 主进程
  main-hook.js
    ├─ hook require('electron') → 代理 BrowserWindow，追加 preload
    ├─ 远程拉取词典（带缓存 / ETag / 失败回退）
    └─ ipcMain 提供 dict、meta、reload、inject-fallback
        ▼
渲染进程
  preload.js ── require('./translator') ── create(dict, meta, document)
  （若窗口开启 sandbox，主进程改为 dom-ready 时 executeJavaScript 注入同一份 translator）
        ▼
translator.js
  ├─ 精确词条 / 短语 / 正则 三层匹配
  ├─ MutationObserver 跟随 React 局部刷新实时重译
  ├─ 翻译 placeholder / aria-label / title
  └─ 跳过代码块、输入框、可编辑区、Markdown、用户内容区
```

客户端把被改过的文本改回英文时，`characterData` 变更会被观察者捕获并重新翻译；改属性会触发的循环由值缓存挡住。所有异常都被吞掉，最坏情况只是界面保持英文，不影响 GitHub Desktop 启动、登录、提交和同步。

---

## 快速开始

要求：Windows、已安装 [GitHub Desktop](https://desktop.github.com/)、Node.js 18+（仅用于运行自检，运行补丁不需要）。

```powershell
# 1. 自检（可选，无需安装依赖）
node tools/check.mjs

# 2. 安装
powershell -ExecutionPolicy Bypass -File .\tools\install.ps1
```

安装器会做四件事：定位 `GitHubDesktop.exe`、把 `src/` 与 `dict/` 复制到 `%LOCALAPPDATA%\gh-desktop-cn\patch`、写 `config.json`、生成静默启动器 `launch.vbs`。默认还会备份并改写桌面快捷方式（可用 `-NoShortcut` 跳过）。

**完全退出 GitHub Desktop 后**，从桌面快捷方式或 `launch.vbs` 启动。打开任一仓库，`Changes` 应显示为「更改」、`Current Branch` 为「当前分支」。

常用参数：

```powershell
# 客户端装在非默认位置
.\tools\install.ps1 -DesktopExe 'D:\Apps\GitHubDesktop\GitHubDesktop.exe'

# 用自己 fork 的词典 / 国内 CDN
.\tools\install.ps1 -DictUrl 'https://cdn.jsdelivr.net/gh/yy123qiuqiu/gh-desktop-cn@main/dict/zh-CN.json'
```

卸载：

```powershell
powershell -ExecutionPolicy Bypass -File .\tools\uninstall.ps1
```

---

## 配置

`%LOCALAPPDATA%\gh-desktop-cn\config.json`

| 字段 | 默认 | 说明 |
|---|---|---|
| `enabled` | `true` | 设为 `false` 即临时关闭汉化，不用卸载 |
| `dictUrl` | 本仓库 API contents 地址 | 主词典源；走 `api.github.com`，匿名限额 60 次/小时，6 小时查一次足够 |
| `dictFallbackUrls` | raw、jsDelivr | 主源失败时按序尝试；装自己的 fork 时可改成对应地址 |
| `checkIntervalHours` | `6` | 词典检查周期；想立刻生效可删掉 `dict-cache.json` 后重启 |
| `logLevel` | `warn` | `silent` / `warn` / `info` |
| `forceSandboxInjection` | `false` | 强制走 `executeJavaScript` 注入通道 |

日志：`hook.log`；词典缓存：`dict-cache.json`；缓存元信息（检查时间、ETag）：`dict-meta.json`。日志超过 512 KiB 会滚写。

---

## 词典

`dict/zh-CN.json` 是唯一需要维护的文件，格式见 [dict/schema.md](dict/schema.md)。核心结构：

```jsonc
{
  "schema": 1,
  "static": { "Current Branch": "当前分支" },   // 精确匹配，主力
  "phrases": { "Pull Request": "拉取请求" },     // 短文案内的词边界替换
  "attributes": { "placeholder": { "Filter": "筛选" } },
  "regex": [{ "pattern": "^(\\d+) days? ago$", "replace": "$1 天前" }],
  "groups": [
    { "name": "3.x", "versionRange": ">=3.0", "static": { "Preview": "预览" } }
  ],
  "excludeSelectors": [".markdown-body", ".diff-content"]
}
```

新增词条的流程就是：改 JSON → `node tools/check.mjs` → push。客户端最多 6 小时后自动生效，无需用户做任何操作。

**有意不做的事**：不翻译仓库名、用户名、分支名、提交信息、代码、评论、README；不整页机翻；不拦截网络请求；不读取凭据；不上报任何统计。词典里 `maxTextLength`（120）和 `phraseMaxLength`（60）就是为了防止长文本被误改。觉得某处不该翻，往 `excludeSelectors` 加一条选择器即可，同样是改词典、不用发版。

---

## 发布到自己的 GitHub

```powershell
.\tools\publish.ps1 -Token <你的 GitHub Token>
```

Token 需要 `repo` 权限。脚本会用 REST API 创建仓库（若不存在）、把代码里的 `OWNER` 占位符替换成你的用户名、初始化 Git 仓库、提交并推送到 `main`。Token 只在 push 时通过临时 HTTP 头传递，**不会写进 `.git/config` 或任何文件**。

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
│  ├─ main-hook.js      主进程注入、词典拉取、BrowserWindow 代理
│  ├─ preload.js        渲染层入口，保留原 preload
│  └─ translator.js     纯翻译逻辑（UMD，可被自检直接 require）
├─ dict/
│  ├─ zh-CN.json        词典（唯一需要随 GitHub 界面更新的文件）
│  └─ schema.md         词典格式说明
├─ tools/
│  ├─ install.ps1       安装
│  ├─ uninstall.ps1     卸载与快捷方式恢复
│  ├─ check.mjs         自检 + 模拟 DOM 冒烟测试
│  └─ publish.ps1       一键发布到 GitHub
├─ .github/workflows/validate.yml
├─ package.json
└─ README.md
```

---

## 排查

| 现象 | 处理 |
|---|---|
| 界面仍是英文 | 确认是从快捷方式/`launch.vbs` 启动；完全退出后重试；看 `hook.log` |
| 少数地方没翻译 | 词典未覆盖，加词条；开 `logLevel: "info"` 看词典来源 |
| 词典更新没生效 | 删 `dict-cache.json` 与 `dict-meta.json` 后重启，或调小 `checkIntervalHours` |
| 想临时切回英文 | `config.json` 设 `enabled: false`，重启客户端 |
| 升级客户端后失效 | 检查快捷方式是否被官方安装程序重置，重新跑一次 `install.ps1` |
| 某处被误翻译 | 往 `excludeSelectors` 加选择器，或删掉对应 `phrases` 条目 |

---

## 许可与说明

MIT。本项目仅做界面文字替换，不包含 GitHub Desktop 的任何代码或资源；使用时请遵守 GitHub 的服务条款。词典条目由社区维护，可能随 GitHub Desktop 版本变化而需要补充。
