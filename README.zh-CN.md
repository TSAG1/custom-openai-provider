# Custom OpenAI-Compatible Provider for Copilot

在 GitHub Copilot Chat 里直接使用**你自己的 OpenAI 兼容端点**（自定义 `Base URL` + `API Key`）。模型列表自动从 `{baseUrl}/models` 发现并定时刷新。

[English](README.md)

> **源码仓库**：<https://github.com/TSAG1/custom-openai-provider> · **问题反馈**：<https://github.com/TSAG1/custom-openai-provider/issues>
>
> 全部逻辑都在单个文件 [`src/extension.ts`](src/extension.ts) 中，零运行时依赖，你可以逐行审阅后再安装。

## ✨ 功能

- 注册为 VS Code **Language Model Chat Provider**（vendor `customopenai`），你的模型会出现在 Copilot Chat 的模型选择器中
- **自动发现模型**：`GET {baseUrl}/models`，支持后台定时刷新与手动刷新命令
- **流式对话**（OpenAI SSE → VS Code `LanguageModelTextPart`）
- **工具调用**（OpenAI `tools` / `tool_calls` ↔ VS Code tool-call parts），可配合 Copilot Agent 模式
- **识图能力** —— 聊天中附加的图片、或工具（截图 / 读文件等）返回的图片，都会以 OpenAI `image_url` content part 形式转发；识图模型通过模型 ID 自动识别，也可通过 `/models` 元数据或设置项声明。纯文本模型会**静默丢弃**图片，服务端不会收到它无法处理的请求
- **思考过程（Reasoning）** —— `delta.reasoning_content`（DeepSeek、GLM、Qwen、vLLM 等）和 `delta.reasoning`（OpenRouter 等）会流式输出为答案前的可折叠 **Thinking** 块，并在工具调用轮次作为 `reasoning_content` 回传（DeepSeek 要求）。推理模型通过模型 ID 自动识别，或由 `/models` 元数据声明
- **真实上下文窗口** —— 从 `/models`（`context_length` / `max_model_len`）读取、从 Ollama 原生 `/api/tags` 探测，或按模型手动设置；向 VS Code 报告的 输入 + 输出 之和始终等于真实窗口
- **配置简单**：一个命令依次填写 Base URL 与 API Key，Key 保存在 VS Code `SecretStorage`

兼容所有实现 OpenAI API 的服务：OpenAI、Azure OpenAI、Ollama、LM Studio、LiteLLM、vLLM、one-api / new-api 等。

## 📦 安装

### 从 `.vsix` 安装

1. 获取 `.vsix` 文件（见本仓库 Releases）
2. 在 VS Code 扩展视图点 `⋯` → **从 VSIX 安装...**
3. 按提示重新加载窗口

### 从源码构建

```bash
git clone <本仓库>
cd custom-openai-provider
npm install
npm run compile
npx @vscode/vsce package
```

然后按上面的方式安装生成的 `.vsix`。

> **要求：** VS Code **1.116.0** 及以上，并已启用 GitHub Copilot Chat 扩展。

## 🚀 使用

1. 打开命令面板（`Ctrl+Shift+P` / `Cmd+Shift+P`），运行 **Custom OpenAI: Configure Base URL & API Key**
2. 依次输入 **Base URL**（如 `https://api.openai.com/v1`、`http://localhost:11434/v1`）和 **API Key**
3. 打开 Copilot Chat → 点击模型选择器 → 在 **Custom OpenAI Compatible** 下选择模型
4. 服务端新增模型后想立刻看到，运行 **Custom OpenAI: Refresh Model List**

尚未配置时，打开模型选择器会出现带 **Configure** 按钮的提示，点击即可进入配置。

## ⚙️ 设置项

| 设置 | 默认值 | 说明 |
|---|---|---|
| `customOpenAi.baseUrl` | `""` | OpenAI 兼容 API 的基地址，模型列表从 `{baseUrl}/models` 获取 |
| `customOpenAi.apiKey` | `""` | API Key 回退项。**建议使用配置命令**，密钥会存入 SecretStorage |
| `customOpenAi.extraModelIds` | `[]` | 即使 `/models` 不返回也要显示的模型 ID（请求失败时同样生效） |
| `customOpenAi.refreshIntervalMinutes` | `10` | 模型列表后台刷新间隔（分钟），`0` 为关闭 |
| `customOpenAi.visionModelIds` | `[]` | 自动识别遗漏时，强制视为识图模型的精确模型 ID |
| `customOpenAi.nonVisionModelIds` | `[]` | 强制视为**非**识图模型的精确模型 ID（优先级高于自动识别） |
| `customOpenAi.imageDetail` | `"auto"` | 图片的 OpenAI `detail` 字段：`auto`、`low` 或 `high` |
| `customOpenAi.defaultMaxInputTokens` | `128000` | 模型真实上下文窗口未知时的默认最大**输入** tokens。原样上报——VS Code 显示的总量 = 输入 + 输出 |
| `customOpenAi.defaultMaxOutputTokens` | `8192` | 模型真实上下文窗口未知时的默认最大**输出** tokens |
| `customOpenAi.contextLengths` | `{}` | 按模型 ID 精确指定上下文窗口，如 `{ "deepseek-chat": 128000 }`。优先级最高 |
| `customOpenAi.ollamaContextDetection` | `true` | Base URL 以 `/v1` 结尾时，额外查询 Ollama 原生 `/api/tags` 获取真实上下文长度 |
| `customOpenAi.reasoningModelIds` | `[]` | 自动识别遗漏时，强制视为推理模型的精确模型 ID |
| `customOpenAi.nonReasoningModelIds` | `[]` | 强制视为**非**推理模型的精确模型 ID（优先级高于自动识别） |
| `customOpenAi.showReasoning` | `"always"` | `always` 以可折叠块显示思考过程；`never` 隐藏（模型仍会思考，只是不显示） |
| `customOpenAi.reasoningEffort` | `"none"` | 推理模型发送的 `reasoning_effort`。`none` 不发送该字段，由服务端使用模型默认值 |
| `customOpenAi.reasoningEfforts` | `{}` | 按模型覆盖 `reasoning_effort`，如 `{ "o3": "medium" }` |

## 🔒 安全说明

请务必阅读——这个扩展会处理凭据，并把你的对话内容发送到第三方端点。

- **扩展只会与你配置的端点通信。** 请求直接从 VS Code 发往 `{baseUrl}/models` 和 `{baseUrl}/chat/completions`（Ollama 上下文探测时会额外请求去掉 `/v1` 后的 `/api/tags`），代码中没有任何代理、遥测、统计或其他网络目标。你可以直接查看 [`src/extension.ts`](src/extension.ts) 验证——它只有一个文件。
- **API Key 保存在 VS Code SecretStorage**（操作系统密钥链 / 凭据管理器），而不是 `settings.json`。如果你直接把 key 写进 `customOpenAi.apiKey` 设置项，它会以明文出现在用户 `settings.json` 中——请避免这样做，更不要提交到代码仓库。根据你的同步配置，Settings Sync 还可能把该文件上传到 Microsoft / GitHub。
- **聊天中发送的所有内容都会以明文形式到达该端点**——包括提示词、选中的代码、Copilot 工具读取的文件内容以及工具结果。请使用你信任的端点，在把源代码发送到外部服务时遵守公司规定。
- **扩展不会校验端点的可信度。** 如果你把它指向恶意或被入侵的服务器，对方可以看到你的 key 和全部对话内容。务必仔细核对 Base URL，尤其是从文档或聊天消息里复制过来的时候。
- **除非 `.vsix` 来自本项目的官方发布，否则请视为不可信。** 被篡改的构建可能窃取你的 key。本仓库的构建未签名，VS Code 会提示"发布者未验证"，这是正常现象。
- **Key 以 `Authorization: Bearer <key>` 形式发送。** 部分网关（如 one-api / new-api、LiteLLM）支持；需要自定义请求头的服务暂不支持。
- 想删除已保存的 key：运行配置命令并把 API Key 留空。想完全卸载：移除扩展并删除 `customOpenAi.*` 设置。

## 🧭 已知限制

- Token 计数为粗略估算（`字符数 / 4`），长上下文可能由你的服务端而不是 VS Code 截断
- 识图能力通过模型 ID（`gpt-4o`、`*-vl`、`glm-4.*v`、`claude-*`、`gemini*`、`llava` 等）或 `/models` 元数据推断；推断不准时用 `visionModelIds` / `nonVisionModelIds` 覆盖
- 图片以 base64 data URL 发送，大图会显著增加请求体积与 token 消耗
- 标准 OpenAI `/models` 接口本身不包含上下文长度字段，无法从协议层面获取；该值来自厂商扩展字段、Ollama 原生接口或 `customOpenAi.contextLengths`（按模型）。拿到真实窗口时，输入+输出会拆分到恰好等于该窗口；拿不到时原样上报 `defaultMaxInputTokens` / `defaultMaxOutputTokens` 这一对默认值
- 可折叠思考块使用 Markdown `<details>` 实现；VS Code 原生思考 UI（`LanguageModelThinkingPart`）属于 proposed API，若未来 VS Code 版本对该扩展开放，会自动启用
- 仅支持 `Authorization: Bearer` 鉴权
- 需要 VS Code ≥ 1.116.0（`LanguageModelChatProvider` API 从该版本起才稳定）

## 📄 许可证

MIT — 见 [LICENSE](LICENSE)。

## 🙏 致谢

受 *GLM Chat Provider*、*OpenCode Go Provider for Copilot* 等社区扩展启发，它们使用了相同的 VS Code `languageModelChatProviders` 扩展点。
