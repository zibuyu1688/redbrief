# RedBrief · Reddit 帖评一键提取与中文总结助手

Chrome 扩展（Manifest V3），纯前端、**默认不需要任何 API Key**。

打开任意 Reddit 帖子详情页 → 点右下角悬浮按钮（或工具栏图标 → 一键提取并复制）→ 扩展自动抓取主帖与高赞评论、清洗去噪、拼好中文总结 Prompt → 写入系统剪贴板 → 弹出提示并自动打开 ChatGPT / Grok 新标签页。你只需在新页面 `Cmd+V` / `Ctrl+V` 发送即可。

---

## 1. 安装

1. 打开 Chrome 地址栏输入 `chrome://extensions/`
2. 右上角打开「开发者模式」
3. 点「加载已解压的扩展程序」，选择本目录 `RedBrief/`（即含 `manifest.json` 的这一层）
4. 打开任意 Reddit 帖子详情页（形如 `https://www.reddit.com/r/xxx/comments/...`），右下角出现 **R 一键总结** 按钮

> 不需要构建步骤、不需要后端、不需要 npm install。图标已包含在 `icons/` 中。

## 2. 使用

### 悬浮按钮
在帖子详情页点右下角 **一键总结** → 等待提示「已复制 XX 条高赞评论，请在新页面直接粘贴发送」→ 自动跳转目标 AI → 粘贴发送。

### 工具栏图标
点右上角 RedBrief 图标 → 确认页面已识别 → 点「一键提取并复制」。Popup 里可直接切换目标工具和提示词模式。

### 设置页
Popup 点 ⚙，或右键图标 → 选项。可配置：

| 配置项 | 默认 | 说明 |
| --- | --- | --- |
| 目标工具 | ChatGPT | 网页：ChatGPT / Grok / 仅复制；直连：MiniMax / OpenAI / Claude / DeepSeek / Qwen / Kimi |
| 提示词模式 | 1 分钟快速总结 | 四板块快读 / 精简要点 / 实操清单 / 自定义模板 |
| 自定义 Prompt | 内置模板 | 支持 `{{subreddit}}` `{{title}}` `{{url}}` `{{author}}` `{{count}}` 占位符 |
| 高赞一级评论上限 | 70 | 需求建议 60～80 条 |
| 每条二级回复数 | 2 | 赞同最高的 1～2 条，带层级与赞同数标注 |
| 总输出字符上限 | 19000 | 控制在 15,000～20,000 字符，避免网页端超长报错 |
| 悬浮按钮 | 开 | 只在 Reddit 帖子详情页显示 |

所有配置由 `chrome.storage.local` 记住，刷新、重启浏览器都保留。

### 博主主页
扩展详情页的「主页」、Popup 页脚、设置页底部、总结结果页底部均有 **博主主页** 入口，点击新标签打开 `https://scys.ai`。

## 3. 抓取与清洗规则

- **生效页面**：`reddit.com/r/*/comments/*`（含 www / old / sh 子域）
- **抓取方式**：同源请求帖子路径拼接的 `.json?sort=top&limit=150&depth=2&raw_json=1`，直接复用浏览器当前登录会话，不解析 DOM、不受网页广告干扰；失败时自动退回 `old.reddit.com` 的 JSON 接口，再退回后台请求
- **剔除**：广告位、`AutoModerator`、`[deleted]` / `[removed]`、少于 15 字符的水评、纯链接评论、常见套话水评
- **正文清洗**：HTML 实体解码、零宽字符清除、Markdown 图片/长链接瘦身、空白压缩
- **排序与篇幅**：一级评论按赞同数降序，每条附赞同最高的 1～2 条二级回复；按字符预算自适应截断（优先保住一级评论，必要时减少二级回复、再截断单条正文），输出稳定落在 15,000～20,000 字符区间

## 4. 内置默认 Prompt 模板

```
请阅读以下 Reddit 帖子及高赞评论，用简体中文快速提炼核心内容，方便用户在 1 分钟内看懂整篇讨论。
输出要求：
1. 严格按照以下 4 个板块输出，不要加开场白、结束语或多余的整体总结段。
2. 每条要点控制在 1～2 句话内，重点结论加粗放句首，具体案例或数据用括号简写，避免大段文字堆砌。
3. 忠于原文与评论数据，不编造未提及的信息；涉及专业名词、品牌或工具名时保留英文原名。
输出结构：
### 1. 一句话看懂原帖
- 用 1～2 句话概括发帖人的背景、核心问题或讨论主题。
### 2. 评论区主流观点（共识）
- 提炼 3～5 条获赞最多、最核心的观点或共同经验。
### 3. 争议与风险点
- 提炼 2～3 条主要的反对意见、常见误区或潜在风险（如无明显争议可写“评论区意见较为一致，无明显争议”）。
### 4. 可落地的实操建议
- 提炼 3～5 条评论区给出的具体方法、工具或避坑建议。
```

## 5. API 直连总结（可选，6 家）

默认流程不需要 API Key。如果想让插件在内部直接调用大模型出中文总结（不跳转网页）：

1. 设置页把「目标工具」改为对应的 **XX 直连总结**
2. 在「API 直连」卡片切换到同一服务商，勾选启用
3. 填入你自己的 API Key（只存在本机，不上传），确认 Base URL 和模型
4. 点「测试连接」验证
5. 回到 Reddit 帖子页点按钮，总结显示在独立结果页，可一键复制

| 服务商 | 默认 Base URL | 默认模型 | 协议 |
| --- | --- | --- | --- |
| MiniMax | `https://api.minimaxi.com/v1` | `MiniMax-M4` | 类 OpenAI + `reasoning_split` |
| ChatGPT / OpenAI | `https://api.openai.com/v1` | `gpt-4o-mini` | Chat Completions |
| Claude | `https://api.anthropic.com/v1` | `claude-3-5-haiku-latest` | Anthropic `/messages` |
| DeepSeek | `https://api.deepseek.com/v1` | `deepseek-chat` | OpenAI 兼容 |
| 通义千问 Qwen | `https://dashscope.aliyuncs.com/compatible-mode/v1` | `qwen-plus` | OpenAI 兼容 |
| Kimi | `https://api.moonshot.cn/v1` | `moonshot-v1-8k` | OpenAI 兼容 |

模型名是可编辑输入框，上面只是常用默认值，按你账号实际可用的模型填写即可。各家配置分开保存，互不干扰。

协议细节：

- OpenAI 兼容族统一 `POST {baseURL}/chat/completions`，`Authorization: Bearer <key>`；输出上限按各家实际支持的参数下发（`max_tokens` / `max_completion_tokens`）。
- Claude 走 `POST {baseURL}/messages`，密钥放 `x-api-key` 请求头，带 `anthropic-version: 2023-06-01`，正文从 `content[].text` 提取。
- MiniMax 参照 WorkBuddy 配置：传 `reasoning_split: true`，思考内容走 `reasoning_content`；`reasoning_effort` 可选 low / medium / high / xhigh / max；**不传** `thinking.disabled`、`temperature`、`top_p`。
- 老版本保存的 MiniMax 配置会在首次读取时自动迁移到新结构，不需要重新填 Key。

## 6. 文件结构

```
RedBrief/
├── manifest.json            MV3 清单
├── icons/                   16/48/128 图标
├── src/
│   ├── core.js              纯逻辑：URL 判定 / 清洗 / 排序 / 截断 / Prompt 拼接
│   ├── background.js        service worker：流程编排 / 剪贴板 / 跳转 / 6 家 API 直连调用
│   ├── content.js           内容脚本：悬浮按钮 / 同源抓取 / 响应后台指令
│   ├── content.css          悬浮按钮与 Toast 样式
│   ├── popup.html/js/css    工具栏弹出面板
│   ├── options.html/js/css  设置页
│   ├── offscreen.html/js    离屏文档：写系统剪贴板
│   └── result.html/js/css   直连总结结果页
├── tools/make_icons.py      图标生成脚本（可选）
└── tests/
    ├── core.test.mjs        单元测试（node --test）
    └── e2e.mjs              浏览器端到端测试（Playwright）
```

## 7. 测试

```bash
# 单元测试（无需额外依赖）
cd RedBrief && node --test tests/core.test.mjs

# 端到端测试（需要 Playwright + Chrome）
NODE_PATH=~/.npm-global/lib/node_modules node tests/e2e.mjs
```

端到端测试会在真实 Chrome 中加载未打包扩展，用路由拦截伪造 Reddit 页面与 `.json` 及 6 家 API，验证：扩展加载、悬浮按钮注入、清洗结果、剪贴板内容、自动跳转、Popup/设置页渲染、各家请求参数与结果落盘。

## 8. 常见问题

- **点了没反应 / 提示「当前不是帖子详情页」**：确认地址栏是 `reddit.com/r/.../comments/...`，不是首页或版块页。
- **剪贴板没写入**：Chrome 可能在权限弹窗里拒绝了访问。到 `chrome://settings/content/clipboard` 允许本站点；扩展还会自动回退到内容脚本通道。
- **抓取失败 / 返回不是 JSON**：Reddit 偶发风控。稍后重试，或先进页面手动刷新一次再点按钮；扩展会依次尝试同域 JSON、old.reddit.com JSON、后台请求。
- **字符数没到 15,000**：帖子评论本身较少时不会硬凑字数，只输出实际抓到的高质量内容。
- **某家 API 报 400 / 401**：确认 Key 有效、模型名属于该账号、Base URL 与服务商匹配；Claude 不要填成 OpenAI 兼容地址，Qwen 的 base URL 必须带 `/compatible-mode/v1`。
- **MiniMax 报 400**：确认 Key 有效、模型名正确；M4 / M3.1-Flash 不支持关闭思考，思考深度别选 `none`。
