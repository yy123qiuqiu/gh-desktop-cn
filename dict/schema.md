# 词典格式（schema 1）

词典是补丁唯一需要持续维护的数据文件，独立于补丁代码与 GitHub Desktop 版本。

## 顶层字段

| 字段 | 类型 | 必填 | 说明 |
|---|---|---|---|
| `schema` | number | 是 | 固定为 `1` |
| `locale` | string | 否 | 语言标记，如 `zh-CN` |
| `updatedAt` | string | 否 | 维护日期，便于人工比对 |
| `minPatchVersion` | string | 否 | 需要的最低补丁版本 |
| `maxTextLength` | number | 否 | 超过此长度的文本节点不翻译，默认 120 |
| `phraseMaxLength` | number | 否 | 短语替换仅作用于不超过此长度的文案，默认 60 |
| `translateAttributes` | boolean | 否 | 是否翻译属性，默认 `true` |
| `static` | object | 是 | 英文原文 → 中文，精确匹配（主力） |
| `phrases` | object | 否 | 短文案内的词边界替换 |
| `attributes` | object | 否 | 属性词典，键为 `placeholder` / `aria-label` / `title` |
| `regex` | array | 否 | 正则规则，用于动态文案 |
| `groups` | array | 否 | 按客户端版本加载的附加词条 |
| `excludeSelectors` | array | 否 | 追加的 CSS 排除选择器 |

## 匹配顺序

1. `static` 精确匹配（含首尾空白的保留）
2. `phrases` 长词优先的词边界替换，仅当文案不超过 `phraseMaxLength`
3. `regex` 依次尝试

已经包含中文的文本不再做词条替换，但仍会走 `regex`（用于时间等混合格式）。

内置排除：`script`、`style`、`code`、`pre`、`textarea`、`input`、`select`、`option`、`svg`、`math`、`noscript`、`template`、`iframe`、`canvas`、`[contenteditable="true"]`、`[data-gh-cn-skip]`、`.markdown-body`、`.cm-editor`、`.monaco-editor`。

## groups 与 versionRange

```json
{
  "name": "GitHub Desktop 3.x",
  "versionRange": ">=3.0",
  "static": { "Preview": "预览" },
  "phrases": { "Pull Request": "拉取请求" },
  "attributes": { "aria-label": {} },
  "excludeSelectors": []
}
```

`versionRange` 支持：

- `*` 任意版本（默认）
- `>=3.0`、`>3.0`、`<=3.4`、`<4.0`、`=3.4`
- 空格组合：`>=3.0 <4.0`
- 前缀通配：`3.4.x`

组的 `static` / `phrases` / `attributes` / `excludeSelectors` 会与顶层合并，组内词条覆盖顶层同名词条。运行时版本取自启动路径中的 `app-<版本>`，取不到则用 `app.getVersion()`。

## regex

```json
{ "pattern": "^(\\d+) days? ago$", "replace": "$1 天前", "flags": "", "scope": "text" }
```

- `pattern` / `replace` 为 `RegExp` / `String.replace` 的参数；JSON 里反斜杠要写成 `\\`
- 编译失败的规则会被静默忽略，不影响应用
- `scope` 默认 `text`

## 维护约定

- 只加**界面文案**，不要加提交信息、仓库名、用户名等用户内容
- 词条键保留英文原文的大小写与标点（精确匹配区分大小写）
- 拿不准的长句用 `regex`，不要放宽 `maxTextLength`
- 改完运行 `node tools/check.mjs`：会检查重复键、词条值类型、正则合法性、版本范围与翻译行为
