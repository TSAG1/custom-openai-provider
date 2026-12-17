# Custom OpenAI-Compatible Provider for Copilot

Use **your own OpenAI-compatible endpoint** (custom `Base URL` + `API Key`) directly inside GitHub Copilot Chat. The model list is discovered automatically from `{baseUrl}/models` and refreshed periodically.

[中文说明](README.zh-CN.md)

> **Source repository**: <https://github.com/TSAG1/custom-openai-provider> · **Issues**: <https://github.com/TSAG1/custom-openai-provider/issues>
>
> All logic lives in a single file, [`src/extension.ts`](src/extension.ts), with zero runtime dependencies — read it line by line before installing.

## ✨ Features

- Registers a VS Code **Language Model Chat Provider** (vendor `customopenai`) — your models show up in the Copilot Chat model picker
- **Automatic model discovery** via `GET {baseUrl}/models`, with periodic background refresh and a manual refresh command
- **Streaming chat** (OpenAI SSE → VS Code `LanguageModelTextPart`)
- **Tool calling** (OpenAI `tools` / `tool_calls` ↔ VS Code tool-call parts) — works with Copilot Agent mode
- **Image input** — attach images in chat or let tools (e.g. screenshot/read-file) return them; they are forwarded as OpenAI `image_url` content parts. Vision-capable models are auto-detected from the model ID, or declared via `/models` metadata or settings. For text-only models images are silently dropped, so the server never receives a request it would reject
- **Reasoning / thinking output** — `delta.reasoning_content` (DeepSeek, GLM, Qwen, vLLM, …) and `delta.reasoning` (OpenRouter, …) are streamed into a collapsible **Thinking** block before the answer, and echoed back as `reasoning_content` on tool-call turns (required by DeepSeek). Reasoning models are auto-detected from the model ID or `/models` metadata
- **Real context windows** — read from `/models` (`context_length` / `max_model_len`), probed from Ollama's native `/api/tags`, or set per model; input + output reported to VS Code always add up to the real window
- **Simple setup**: one command asks for Base URL and API Key; the key is stored in VS Code `SecretStorage`

Works with anything that speaks the OpenAI API: OpenAI, Azure OpenAI, Ollama,LM Studio, LiteLLM, vLLM, one-api/new-api, etc.

## 📦 Install

### From a `.vsix` file

1. Get the `.vsix` (from the Releases page of this repository)
2. In VS Code: Extensions view → `⋯` menu → **Install from VSIX...**
3. Reload the window when prompted

### From source

```bash
git clone <this repo>
cd custom-openai-provider
npm install
npm run compile
npx @vscode/vsce package
```

Then install the generated `.vsix` as above.

> **Requirements:** VS Code **1.116.0** or newer, GitHub Copilot Chat extension enabled.

## 🚀 Usage

1. Open the Command Palette (`Ctrl+Shift+P` / `Cmd+Shift+P`) and run **Custom OpenAI: Configure Base URL & API Key**
2. Enter your **Base URL** (e.g. `https://api.openai.com/v1`, `http://localhost:11434/v1`) and your **API Key**
3. Open Copilot Chat → click the model picker → choose a model under **Custom OpenAI Compatible**
4. To pick up newly added models immediately, run **Custom OpenAI: Refresh Model List**

If the provider is not configured yet, a notification with a **Configure** button appears when you open the model picker.

## ⚙️ Settings

| Setting | Default | Description |
|---|---|---|
| `customOpenAi.baseUrl` | `""` | Base URL of the OpenAI-compatible API. Models are listed from `{baseUrl}/models`. |
| `customOpenAi.apiKey` | `""` | API key fallback. **Prefer the configure command**, which stores the key in SecretStorage. |
| `customOpenAi.extraModelIds` | `[]` | Extra model IDs to show even if `/models` does not return them (or the request fails). |
| `customOpenAi.refreshIntervalMinutes` | `10` | Background refresh interval for the model list. `0` disables it. |
| `customOpenAi.visionModelIds` | `[]` | Exact model IDs to force-treat as vision-capable when auto-detection misses them. |
| `customOpenAi.nonVisionModelIds` | `[]` | Exact model IDs to force-treat as **not** vision-capable (overrides auto-detection). |
| `customOpenAi.imageDetail` | `"auto"` | OpenAI `detail` field for images: `auto`, `low` or `high`. |
| `customOpenAi.defaultMaxInputTokens` | `128000` | Assumed max **input** tokens when a model's real context window is unknown. Reported verbatim — VS Code displays input + output as the total. |
| `customOpenAi.defaultMaxOutputTokens` | `8192` | Assumed max **output** tokens when a model's real context window is unknown. |
| `customOpenAi.contextLengths` | `{}` | Exact context window per model ID, e.g. `{ "deepseek-chat": 128000 }`. Highest precedence. |
| `customOpenAi.ollamaContextDetection` | `true` | When the Base URL ends in `/v1`, also query Ollama's native `/api/tags` for real context lengths. |
| `customOpenAi.reasoningModelIds` | `[]` | Exact model IDs to force-treat as reasoning models when auto-detection misses them. |
| `customOpenAi.nonReasoningModelIds` | `[]` | Exact model IDs to force-treat as **non**-reasoning (overrides auto-detection). |
| `customOpenAi.showReasoning` | `"always"` | `always` shows thinking as a collapsible block; `never` hides it (the model still thinks, you just don't see it). |
| `customOpenAi.reasoningEffort` | `"none"` | `reasoning_effort` sent for reasoning models. `none` omits the field so the server uses the model default. |
| `customOpenAi.reasoningEfforts` | `{}` | Per-model `reasoning_effort` override, e.g. `{ "o3": "medium" }`. |

## 🔒 Security

Please read this carefully — this extension handles credentials and sends your prompts to a third-party endpoint.

- **The extension only talks to the endpoint you configure.** Requests go directly from VS Code to `{baseUrl}/models` and `{baseUrl}/chat/completions` (plus `{baseUrl without /v1}/api/tags` for Ollama context detection). There is no proxy, telemetry, analytics, or any other network destination in the code. You can verify this by reading [`src/extension.ts`](src/extension.ts) — it is a single file.
- **Your API key is stored in VS Code SecretStorage** (OS keychain / credential manager) by the configure command, not in `settings.json`. If you instead put the key in the `customOpenAi.apiKey` setting, it is written to your user `settings.json` in plain text — avoid this and never commit it to a repository. Settings sync may also upload that file to Microsoft/GitHub depending on your sync configuration.
- **Everything you send in chat goes to that endpoint in plaintext form** — the prompt, selected code, file contents that Copilot tools read, and tool results. Use an endpoint you trust, and be mindful of company policies when forwarding source code to external services.
- **The extension does not validate the endpoint.** If you point it at a malicious or compromised server, that server can see your key and all conversation content. Always double-check the Base URL, especially when copying it from documentation or chat messages.
- **Treat the `.vsix` as untrusted unless it comes from this project's official releases.** A tampered build could exfiltrate your key. Builds from this repository are unsigned; VS Code will show a "publisher is not verified" warning, which is expected.
- **Keys are sent as `Authorization: Bearer <key>`.** Some gateways (one-api/new-api, LiteLLM) accept this; services requiring custom headers are not supported yet.
- To remove a stored key, run the configure command and leave the API Key field empty. To fully uninstall, remove the extension and delete the `customOpenAi.*` settings.

## 🧭 Known limitations

- Token counting is a rough estimate (`characters / 4`); long contexts may be truncated by your server rather than by VS Code
- Vision support is inferred from model IDs (`gpt-4o`, `*-vl`, `glm-4.*v`, `claude-*`, `gemini*`, `llava`, …) or `/models` metadata; use `visionModelIds` / `nonVisionModelIds` when the heuristic is wrong
- Images are sent as base64 data URLs, so large images increase request size and token usage
- Context length cannot be read from a plain OpenAI `/models` endpoint (the schema has no such field); it comes from vendor extensions, Ollama's native API, or `customOpenAi.contextLengths` (per model). When a real window is known, input + output are split to add up to it; otherwise the `defaultMaxInputTokens` / `defaultMaxOutputTokens` pair is reported verbatim
- The collapsible thinking block uses Markdown `<details>`; VS Code's native thinking UI (`LanguageModelThinkingPart`) is a proposed API and is used automatically if a future VS Code build grants it
- Only `Authorization: Bearer` authentication is supported
- Requires VS Code ≥ 1.116.0 (the `LanguageModelChatProvider` API is only stable from that version)

## 📄 License

MIT — see [LICENSE](LICENSE).

## 🙏 Acknowledgements

Inspired by existing community providers such as *GLM Chat Provider* and *OpenCode Go Provider for Copilot*, which use the same VS Code `languageModelChatProviders` extension point.
