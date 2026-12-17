import * as vscode from 'vscode';

const VENDOR = 'customopenai';
const SECRET_KEY = 'customOpenAi.apiKey';

interface OpenAiModelEntry {
	id?: string;
	name?: string;
	display_name?: string;
	context_length?: number;
	max_model_len?: number;
	max_output_tokens?: number;
	max_tokens?: number;
	capabilities?: { tools?: boolean; vision?: boolean; reasoning?: boolean; thinking?: boolean };
	supports_vision?: boolean;
	supports_reasoning?: boolean;
	supports_thinking?: boolean;
	vision?: boolean;
	reasoning?: boolean;
	thinking?: boolean;
	input_modalities?: string[];
	architecture?: { input_modalities?: string[]; modality?: string };
}

/** Ollama's native `/api/tags` response (the OpenAI-compatible `/v1/models` omits context length). */
interface OllamaModelsResponse {
	models?: Array<{ name?: string; model?: string; details?: { parameter_size?: string } }>;
}

interface OpenAiModelsResponse {
	data?: OpenAiModelEntry[];
	object?: string;
}

type OpenAiContentPart =
	| { type: 'text'; text: string }
	| { type: 'image_url'; image_url: { url: string; detail?: string } };

interface ChatMessageOut {
	role: 'system' | 'user' | 'assistant' | 'tool';
	content?: string | OpenAiContentPart[] | null;
	tool_calls?: unknown[];
	tool_call_id?: string;
	name?: string;
	reasoning_content?: string;
}

/** Native thinking part (proposed API). Only present when VS Code grants the proposal to this extension. */
const ThinkingPart = (vscode as unknown as { LanguageModelThinkingPart?: new (text: string, id?: string) => vscode.LanguageModelTextPart })
	.LanguageModelThinkingPart;

const USER_AGENT = 'custom-openai-provider/0.3.2';

/** Converts a VS Code LanguageModelDataPart into an OpenAI content part, or undefined if unsupported. */
function dataPartToOpenAi(part: vscode.LanguageModelDataPart): OpenAiContentPart | undefined {
	if (part.mimeType.startsWith('image/')) {
		const b64 = Buffer.from(part.data).toString('base64');
		const detail = getConfig<string>('imageDetail', 'auto');
		return {
			type: 'image_url',
			image_url: detail === 'auto' ? { url: `data:${part.mimeType};base64,${b64}` } : { url: `data:${part.mimeType};base64,${b64}`, detail },
		};
	}
	if (part.mimeType === 'text/plain' || part.mimeType === 'text/markdown') {
		return { type: 'text', text: Buffer.from(part.data).toString('utf8') };
	}
	if (part.mimeType === 'application/json') {
		return { type: 'text', text: Buffer.from(part.data).toString('utf8') };
	}
	return undefined;
}

/** Heuristic: which model IDs are likely to support image input. */
const VISION_PATTERNS = [
	/vision/i,
	/vl/i,
	/-vl\b/i,
	/gpt-4o/,
	/gpt-4\.1/,
	/gpt-4-turbo/,
	/gpt-4\d{3}-vision/,
	/gpt-5/,
	/claude-(3|4|sonnet|opus|haiku)/i,
	/gemini/i,
	/glm-4v/i,
	/glm-4\.5v/i,
	/glm-4\.6v/i,
	/qwen.*vl/i,
	/qwen\d.*vl/i,
	/internvl/i,
	/minicpm/i,
	/llava/i,
	/pixtral/i,
	/cogvlm/i,
	/phi-3\.5/i,
	/phi-4/i,
	/mistral-(small|medium|large)/i,
	/o4-mini/,
	/\b(o3|o1)\b/i,
];

export function detectImageInput(id: string): boolean {
	return VISION_PATTERNS.some((re) => re.test(id));
}

/** Heuristic: which model IDs are likely reasoning/thinking models. */
const REASONING_PATTERNS = [
	/think/i,
	/thinking/i,
	/reason/i,
	/\br1\b/i,
	/-r1-/i,
	/deep-research/i,
	/\bqwq\b/i,
	/\b(o1|o3|o4)\b/i,
	/glm-4\.(5|6|7)/i,
	/glm-5/i,
	/gpt-5/i,
	/gpt-oss/i,
	/opus-4\.[5-9]/i,
	/sonnet-4\.[5-9]/i,
	/jaeger/i,
	/minimax-m2/i,
	/kimi-k2/i,
	/step-3/i,
];

export function detectReasoning(id: string): boolean {
	return REASONING_PATTERNS.some((re) => re.test(id));
}

/** Matches the folded reasoning block this extension emits when the native thinking part is unavailable. */
const REASONING_BLOCK_RE =
	/<details\s+data-reasoning="true"\s*>[\s\S]*?<summary>.*?<\/summary>([\s\S]*?)<\/details>/gi;

/** Emits reasoning as a collapsible block in the final answer; Copilot renders it as a foldable "Thinking" section. */
class ReasoningWriter {
	private started = false;

	constructor(private readonly progress: vscode.Progress<vscode.LanguageModelResponsePart>) {}

	private open(): void {
		if (this.started) {
			return;
		}
		this.started = true;
		if (ThinkingPart) {
			return;
		}
		this.progress.report(
			new vscode.LanguageModelTextPart('<details data-reasoning="true">\n<summary>Thinking</summary>\n\n'),
		);
	}

	write(text: string): void {
		if (!text) {
			return;
		}
		this.open();
		if (ThinkingPart) {
			this.progress.report(new ThinkingPart(text));
			return;
		}
		this.progress.report(new vscode.LanguageModelTextPart(text));
	}

	close(): void {
		if (!this.started || ThinkingPart) {
			return;
		}
		this.started = false;
		this.progress.report(new vscode.LanguageModelTextPart('\n\n</details>\n\n'));
	}
}

/** Splits a previous assistant text into (visible answer, reasoning content) by stripping the block we emitted earlier. */
export function splitReasoningBlock(text: string): { content: string; reasoning?: string } {
	if (!REASONING_BLOCK_RE.test(text)) {
		return { content: text };
	}
	REASONING_BLOCK_RE.lastIndex = 0;
	const reasoning: string[] = [];
	const content = text.replace(REASONING_BLOCK_RE, (_m, body: string) => {
		const trimmed = (body as string).trim();
		if (trimmed) {
			reasoning.push(trimmed);
		}
		return '';
	});
	REASONING_BLOCK_RE.lastIndex = 0;
	return { content: content.trim(), reasoning: reasoning.length > 0 ? reasoning.join('\n\n') : undefined };
}

/** Parses `customOpenAi.contextLengths` / `reasoningEfforts`: either a JSON object or "id=tokens,id=tokens". */
export function parseModelMap(raw: unknown): Record<string, string> {
	if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
		const out: Record<string, string> = {};
		for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
			if (typeof k === 'string' && typeof v === 'string' || typeof v === 'number') {
				out[k] = String(v);
			}
		}
		return out;
	}
	const out: Record<string, string> = {};
	if (typeof raw === 'string') {
		for (const pair of raw.split(/[,;\n]/)) {
			const idx = pair.indexOf('=');
			if (idx > 0) {
				out[pair.slice(0, idx).trim()] = pair.slice(idx + 1).trim();
			}
		}
	}
	return out;
}

function getConfig<T>(key: string, fallback: T): T {
	return vscode.workspace.getConfiguration('customOpenAi').get<T>(key, fallback);
}

export class OpenAiCompatibleProvider implements vscode.LanguageModelChatProvider {
	private readonly _onDidChange = new vscode.EventEmitter<void>();
	readonly onDidChangeLanguageModelChatInformation = this._onDidChange.event;

	private cachedInfos: vscode.LanguageModelChatInformation[] = [];
	private serverEntries = new Map<string, OpenAiModelEntry>();
	private refreshTimer: ReturnType<typeof setInterval> | undefined;
	private readonly disposables: vscode.Disposable[] = [];

	constructor(private readonly context: vscode.ExtensionContext) {}

	activate(): void {
		const configChange = vscode.workspace.onDidChangeConfiguration((e) => {
			if (e.affectsConfiguration('customOpenAi')) {
				this.resetAndRefresh();
			}
		});
		this.disposables.push(configChange, this._onDidChange);

		this.restartTimer();

		this.context.subscriptions.push(
			vscode.commands.registerCommand('customOpenAi.manage', async () => {
				await this.promptForConfiguration();
				this.resetAndRefresh();
			}),
			vscode.commands.registerCommand('customOpenAi.refreshModels', () => this.resetAndRefresh()),
		);
	}

	/** Asks the user for baseUrl and apiKey (both stored globally). Returns true when both are set. */
	async promptForConfiguration(): Promise<boolean> {
		const currentUrl = getConfig<string>('baseUrl', 'https://api.openai.com/v1');
		const baseUrl = await vscode.window.showInputBox({
			title: 'Custom OpenAI: Base URL',
			prompt: 'OpenAI-compatible base URL, e.g. https://api.openai.com/v1 or http://localhost:11434/v1',
			value: currentUrl,
			placeHolder: 'https://your-host/v1',
			ignoreFocusOut: true,
			validateInput: (v) => {
				if (!v.trim()) {
					return 'Base URL is required';
				}
				try {
					const u = new URL(v.trim());
					return u.protocol === 'http:' || u.protocol === 'https:' ? undefined : 'Only http/https URLs are supported';
				} catch {
					return 'Not a valid URL';
				}
			},
		});
		if (baseUrl === undefined) {
			return false;
		}

		const currentKey = await this.context.secrets.get(SECRET_KEY);
		const apiKey = await vscode.window.showInputBox({
			title: 'Custom OpenAI: API Key',
			prompt: 'API key sent as "Authorization: Bearer <key>" (stored securely; leave empty for endpoints that do not need a key)',
			value: currentKey ?? '',
			password: true,
			ignoreFocusOut: true,
		});
		if (apiKey === undefined) {
			return false;
		}

		await vscode.workspace
			.getConfiguration('customOpenAi')
			.update('baseUrl', baseUrl.trim(), vscode.ConfigurationTarget.Global);
		if (apiKey.trim()) {
			await this.context.secrets.store(SECRET_KEY, apiKey.trim());
		} else {
			await this.context.secrets.delete(SECRET_KEY);
		}
		return true;
	}

	deactivate(): void {
		if (this.refreshTimer) {
			clearInterval(this.refreshTimer);
		}
		this.disposables.forEach((d) => d.dispose());
	}

	private restartTimer(): void {
		if (this.refreshTimer) {
			clearInterval(this.refreshTimer);
		}
		const minutes = getConfig<number>('refreshIntervalMinutes', 10);
		if (minutes > 0) {
			this.refreshTimer = setInterval(() => {
				this.refreshModels().catch(() => undefined);
			}, minutes * 60 * 1000);
		}
	}

	private resetAndRefresh(): void {
		this.cachedInfos = [];
		this.restartTimer();
		this.refreshModels().catch(() => undefined);
	}

	private async getApiKey(): Promise<string | undefined> {
		const secret = await this.context.secrets.get(SECRET_KEY);
		if (secret && secret.trim()) {
			return secret.trim();
		}
		const setting = getConfig<string>('apiKey', '');
		return setting.trim() ? setting.trim() : undefined;
	}

	/** Returns the Authorization header, or {} when no key is configured (open local endpoints). */
	private async authHeaders(): Promise<Record<string, string>> {
		const apiKey = await this.getApiKey();
		return apiKey ? { Authorization: `Bearer ${apiKey}` } : {};
	}

	/** True when the user has pointed the provider at an endpoint (baseUrl changed from the default). */
	private isConfigured(): boolean {
		return getConfig<string>('baseUrl', '').trim().length > 0;
	}

	private baseUrl(): string {
		return getConfig<string>('baseUrl', '').trim().replace(/\/+$/, '');
	}

	private async fetchModels(token: vscode.CancellationToken): Promise<OpenAiModelEntry[]> {
		const baseUrl = this.baseUrl();
		const resp = await fetch(`${baseUrl}/models`, {
			method: 'GET',
			headers: {
				...(await this.authHeaders()),
				'User-Agent': USER_AGENT,
			},
		});
		if (!resp.ok) {
			throw new Error(`Fetching models failed: HTTP ${resp.status}`);
		}
		const body = (await resp.json()) as OpenAiModelsResponse | OpenAiModelEntry[];
		const list = Array.isArray(body) ? body : body.data ?? [];
		return list.filter((m) => typeof m?.id === 'string' && m.id.length > 0);
	}

	/** True when the model is a thinking/reasoning model: explicit setting > server metadata > ID heuristic. */
	isReasoningModel(id: string): boolean {
		const forced = getConfig<string[]>('reasoningModelIds', []);
		const nonReasoning = getConfig<string[]>('nonReasoningModelIds', []);
		if (nonReasoning.includes(id)) {
			return false;
		}
		if (forced.includes(id)) {
			return true;
		}
		const entry = this.serverEntries.get(id);
		const fromServer =
			entry?.capabilities?.reasoning === true ||
			entry?.capabilities?.thinking === true ||
			entry?.supports_reasoning === true ||
			entry?.supports_thinking === true ||
			entry?.reasoning === true ||
			entry?.thinking === true;
		return fromServer || detectReasoning(id);
	}

	/**
	 * Resolves the *total* context window for a model from explicit settings, the Ollama probe or
	 * server metadata. Returns undefined when nothing is known — in that case the
	 * defaultMaxInputTokens / defaultMaxOutputTokens pair is reported verbatim (VS Code shows their sum).
	 */
	private resolveContextLength(id: string, entry: OpenAiModelEntry, ollamaContexts: Map<string, number>): number | undefined {
		const overrides = parseModelMap(getConfig('contextLengths', {}));
		const exact = overrides[id];
		if (exact && Number(exact) > 0) {
			return Number(exact);
		}
		const fromOllama = ollamaContexts.get(id);
		if (fromOllama && fromOllama > 0) {
			return fromOllama;
		}
		if (entry.context_length && entry.context_length > 0) {
			return entry.context_length;
		}
		if (entry.max_model_len && entry.max_model_len > 0) {
			return entry.max_model_len;
		}
		return undefined;
	}

	/** Ollama's native API exposes context lengths that the OpenAI-compatible `/v1/models` omits. */
	private async probeOllamaContexts(baseUrl: string): Promise<Map<string, number>> {
		const map = new Map<string, number>();
		if (!getConfig<boolean>('ollamaContextDetection', true)) {
			return map;
		}
		// `http://host:11434/v1` -> `http://host:11434/api/tags`; skip anything that doesn't look like Ollama.
		const native = baseUrl.replace(/\/v1\/?$/, '');
		if (native === baseUrl) {
			return map;
		}
		try {
			const resp = await fetch(`${native}/api/tags`, {
				method: 'GET',
				headers: await this.authHeaders(),
				signal: AbortSignal.timeout(3000),
			});
			if (!resp.ok) {
				return map;
			}
			const body = (await resp.json()) as OllamaModelsResponse & {
				models?: Array<{ model?: string; name?: string; model_info?: Record<string, unknown> }>;
			};
			for (const m of body.models ?? []) {
				const fullName = m.model ?? m.name ?? '';
				const openAiId = fullName.replace(/:latest$/, '');
				const meta = m.model_info ?? {};
				const ctx = meta['general.context_length'] ?? meta[`${fullName}.context_length`];
				if (openAiId && typeof ctx === 'number' && ctx > 0) {
					map.set(openAiId, ctx);
				}
			}
		} catch {
			// Not Ollama, or unreachable: fall back to server metadata / defaults.
		}
		return map;
	}

	private buildInfos(entries: OpenAiModelEntry[], ollamaContexts: Map<string, number> = new Map()): vscode.LanguageModelChatInformation[] {
		const defaultIn = getConfig<number>('defaultMaxInputTokens', 128000);
		const defaultOut = getConfig<number>('defaultMaxOutputTokens', 8192);
		const extra = getConfig<string[]>('extraModelIds', []);
		const forcedVision = getConfig<string[]>('visionModelIds', []);
		const forcedNonVision = getConfig<string[]>('nonVisionModelIds', []);

		const byId = new Map<string, OpenAiModelEntry>();
		for (const e of entries) {
			if (e.id) {
				byId.set(e.id, e);
			}
		}
		const ids = new Set<string>([...byId.keys(), ...extra, ...ollamaContexts.keys()]);

		const infos: vscode.LanguageModelChatInformation[] = [];
		for (const id of ids) {
			const entry = byId.get(id) ?? {};
			const visionFromServer =
				entry.capabilities?.vision === true ||
				entry.supports_vision === true ||
				entry.vision === true ||
				(entry.architecture?.input_modalities ?? entry.input_modalities ?? []).some((m) =>
					/image|vision/i.test(m),
				) ||
				/image|vision/i.test(entry.architecture?.modality ?? '');
			const visionExplicit =
				forcedNonVision.includes(id) ? false : forcedVision.includes(id) ? true : undefined;
			// Context window. When a total window is known (per-model setting, Ollama, server metadata),
			// split it so input + output stays equal to that window, because VS Code treats their sum as
			// the total context and reserves maxOutputTokens before sending a request. When nothing is
			// known, report defaultMaxInputTokens / defaultMaxOutputTokens verbatim (VS Code shows their sum).
			const totalContext = this.resolveContextLength(id, entry, ollamaContexts);
			let maxIn: number;
			let maxOut: number;
			if (totalContext && totalContext > 0) {
				maxOut = Math.max(1024, Math.min(entry.max_output_tokens ?? entry.max_tokens ?? defaultOut, Math.floor(totalContext / 2)));
				maxIn = Math.max(1, totalContext - maxOut);
			} else {
				maxOut = Math.max(1024, entry.max_output_tokens ?? entry.max_tokens ?? defaultOut);
				maxIn = Math.max(1, defaultIn);
			}
			infos.push({
				id,
				name: entry.display_name ?? entry.name ?? id,
				family: id.split(/[-_.]/)[0] || id,
				version: '1.0',
				tooltip: `${id} (via ${VENDOR})`,
				maxInputTokens: maxIn,
				maxOutputTokens: maxOut,
				capabilities: {
					toolCalling: entry.capabilities?.tools !== false,
					imageInput: visionExplicit ?? (visionFromServer || detectImageInput(id)),
				},
			});
		}
		infos.sort((a, b) => a.id.localeCompare(b.id));
		return infos;
	}

	private async refreshModels(): Promise<vscode.LanguageModelChatInformation[]> {
		if (!this.isConfigured()) {
			return [];
		}
		const extra = getConfig<string[]>('extraModelIds', []);
		try {
			const entries = await this.fetchModels(new vscode.CancellationTokenSource().token);
			this.serverEntries = new Map(entries.filter((e) => e.id).map((e) => [e.id as string, e]));
			const ollama = await this.probeOllamaContexts(this.baseUrl());
			this.cachedInfos = this.buildInfos(entries, ollama);
		} catch (e) {
			// Keep whatever list we have; fall back to extraModelIds so at least something works.
			if (this.cachedInfos.length === 0 && extra.length > 0) {
				this.cachedInfos = this.buildInfos([]);
			}
		}
		this._onDidChange.fire();
		return this.cachedInfos;
	}

	async provideLanguageModelChatInformation(
		options: vscode.PrepareLanguageModelChatModelOptions,
		token: vscode.CancellationToken,
	): Promise<vscode.LanguageModelChatInformation[]> {
		if (this.cachedInfos.length > 0) {
			return this.cachedInfos;
		}
		if (!this.isConfigured()) {
			if (!options.silent) {
				vscode.window
					.showInformationMessage('Custom OpenAI provider: set your Base URL and API Key to list models.', 'Configure')
					.then((sel) => {
						if (sel === 'Configure') {
							vscode.commands.executeCommand('customOpenAi.manage');
						}
					});
			}
			return [];
		}
		return this.refreshModels().then((infos) => {
			if (token.isCancellationRequested) {
				throw new vscode.CancellationError();
			}
			return infos;
		});
	}

	async provideTokenCount(
		_model: vscode.LanguageModelChatInformation,
		text: string | vscode.LanguageModelChatRequestMessage,
		_token: vscode.CancellationToken,
	): Promise<number> {
		const s = typeof text === 'string' ? text : JSON.stringify(text.content);
		// Rough heuristic: ~1 token per 4 characters.
		return Math.ceil((s?.length ?? 0) / 4);
	}

	async provideLanguageModelChatResponse(
		model: vscode.LanguageModelChatInformation,
		messages: readonly vscode.LanguageModelChatRequestMessage[],
		options: vscode.ProvideLanguageModelChatResponseOptions,
		progress: vscode.Progress<vscode.LanguageModelResponsePart>,
		token: vscode.CancellationToken,
	): Promise<void> {
		if (!this.isConfigured()) {
			throw new Error('Custom OpenAI provider: set Base URL and API Key first (command "Custom OpenAI: Configure Base URL & API Key").');
		}
		const baseUrl = this.baseUrl();
		const reasoning = this.isReasoningModel(model.id);
		const showReasoning = reasoning && getConfig<string>('showReasoning', 'always') !== 'never';
		const body: Record<string, unknown> = {
			model: model.id,
			messages: this.toOpenAiMessages(messages, { imageInput: model.capabilities?.imageInput === true, echoReasoning: reasoning }),
			stream: true,
		};
		if (options.tools && options.tools.length > 0) {
			body.tools = options.tools.map((t) => ({
				type: 'function' as const,
				function: {
					name: t.name,
					description: t.description,
					parameters: t.inputSchema ?? { type: 'object', properties: {} },
				},
			}));
			body.tool_choice = options.toolMode === vscode.LanguageModelChatToolMode.Required ? 'required' : 'auto';
		}
		// `reasoning_effort` is only sent when the user opts in (some servers reject unknown fields).
		const effort = parseModelMap(getConfig('reasoningEfforts', {}))[model.id] ?? getConfig<string>('reasoningEffort', 'none');
		if (reasoning && effort && effort !== 'none') {
			body.reasoning_effort = effort;
		}

		const resp = await fetch(`${baseUrl}/chat/completions`, {
			method: 'POST',
			headers: {
				'Content-Type': 'application/json',
				...(await this.authHeaders()),
				'User-Agent': USER_AGENT,
			},
			body: JSON.stringify(body),
		});
		if (!resp.ok || !resp.body) {
			const detail = await resp.text().catch(() => '');
			throw new Error(`Chat completion failed: HTTP ${resp.status} ${detail.slice(0, 500)}`);
		}

		// Parse the OpenAI SSE stream.
		const reader = resp.body.getReader();
		const decoder = new TextDecoder();
		let buffer = '';
		// pending tool calls across chunks: index -> {callId, name, args}
		const toolCalls = new Map<number, { callId: string; name: string; args: string }>();
		const reasoningWriter = showReasoning ? new ReasoningWriter(progress) : undefined;

		let done = false;
		while (!done && !token.isCancellationRequested) {
			const { value, done: streamDone } = await reader.read();
			if (streamDone) {
				break;
			}
			buffer += decoder.decode(value, { stream: true });

			let nlIndex: number;
			while ((nlIndex = buffer.indexOf('\n')) >= 0) {
				const line = buffer.slice(0, nlIndex).trim();
				buffer = buffer.slice(nlIndex + 1);
				if (!line.startsWith('data:')) {
					continue;
				}
				const data = line.slice(5).trim();
				if (data === '[DONE]') {
					done = true;
					break;
				}
				let chunk: any;
				try {
					chunk = JSON.parse(data);
				} catch {
					continue;
				}
				const delta = chunk?.choices?.[0]?.delta;
				if (!delta) {
					continue;
				}
				// Reasoning arrives as `reasoning_content` (DeepSeek/GLM/Qwen/vLLM) or `reasoning` (OpenRouter/others).
				const reasoningDelta: unknown = delta.reasoning_content ?? delta.reasoning;
				if (typeof reasoningDelta === 'string' && reasoningDelta.length > 0) {
					reasoningWriter?.write(reasoningDelta);
				}
				if (typeof delta.content === 'string' && delta.content.length > 0) {
					reasoningWriter?.close();
					progress.report(new vscode.LanguageModelTextPart(delta.content));
				}
				if (Array.isArray(delta.tool_calls)) {
					reasoningWriter?.close();
					for (const tc of delta.tool_calls) {
						const idx: number = tc.index ?? 0;
						const entry = toolCalls.get(idx) ?? { callId: '', name: '', args: '' };
						if (tc.id) {
							entry.callId = tc.id;
						}
						if (tc.function?.name) {
							entry.name = tc.function.name;
						}
						if (typeof tc.function?.arguments === 'string') {
							entry.args += tc.function.arguments;
						}
						toolCalls.set(idx, entry);
					}
				}
			}
		}

		reasoningWriter?.close();
		for (const tc of [...toolCalls.values()].sort((a, b) => a.callId.localeCompare(b.callId))) {
			let input: object = {};
			try {
				input = tc.args ? JSON.parse(tc.args) : {};
			} catch {
				input = { raw: tc.args };
			}
			progress.report(new vscode.LanguageModelToolCallPart(tc.callId, tc.name, input));
		}
	}

	private toOpenAiMessages(
		messages: readonly vscode.LanguageModelChatRequestMessage[],
		opts: { imageInput: boolean; echoReasoning: boolean },
	): ChatMessageOut[] {
		// For text-only models images are silently dropped (VS Code normally filters them already,
		// but tools may still return image parts); the server never sees an `image_url` it would reject.
		const allowImages = opts.imageInput;
		const out: ChatMessageOut[] = [];
		for (const msg of messages) {
			const role =
				msg.role === vscode.LanguageModelChatMessageRole.User ? 'user' : 'assistant';
			let text = '';
			const images: OpenAiContentPart[] = [];
			let toolCallsForAssistant: unknown[] = [];
			let toolResult: { callId: string; content: string | OpenAiContentPart[] } | undefined;
			let echoedReasoning: string | undefined;

			for (const part of msg.content ?? []) {
				if (part instanceof vscode.LanguageModelTextPart) {
					if (role === 'assistant') {
						// Strip the folded reasoning block we emitted earlier; DeepSeek & friends need it back verbatim.
						const split = splitReasoningBlock(part.value);
						text += split.content;
						if (split.reasoning) {
							echoedReasoning = split.reasoning;
						}
					} else {
						text += part.value;
					}
				} else if (part instanceof vscode.LanguageModelToolCallPart) {
					toolCallsForAssistant.push({
						id: part.callId,
						type: 'function',
						function: { name: part.name, arguments: JSON.stringify(part.input) },
					});
				} else if (part instanceof vscode.LanguageModelToolResultPart) {
					const contents = Array.isArray(part.content) ? part.content : [part.content];
					const textPieces: string[] = [];
					const imagePieces: OpenAiContentPart[] = [];
					for (const c of contents) {
						if (c instanceof vscode.LanguageModelTextPart) {
							textPieces.push(c.value);
						} else if (c instanceof vscode.LanguageModelDataPart) {
							const converted = dataPartToOpenAi(c);
							if (converted) {
								if (converted.type === 'image_url') {
									if (allowImages) {
										imagePieces.push(converted);
									}
								} else {
									textPieces.push(converted.text);
								}
							}
						} else if (typeof c === 'string') {
							textPieces.push(c);
						}
					}
					const joinedText = textPieces.join('\n');
					toolResult = {
						callId: part.callId,
						content:
							imagePieces.length > 0
								? [{ type: 'text', text: joinedText }, ...imagePieces]
								: joinedText,
					};
				} else if (part instanceof vscode.LanguageModelDataPart) {
					const converted = dataPartToOpenAi(part);
					if (converted) {
						if (converted.type === 'image_url') {
							if (allowImages) {
								images.push(converted);
							}
						} else {
							text += converted.text;
						}
					}
				} else if (typeof part === 'string') {
					text += part;
				}
			}

			if (toolResult) {
				out.push({ role: 'tool', tool_call_id: toolResult.callId, content: toolResult.content });
			} else if (role === 'assistant' && toolCallsForAssistant.length > 0) {
				out.push({
					role: 'assistant',
					content: text || null,
					tool_calls: toolCallsForAssistant,
					...(opts.echoReasoning && echoedReasoning ? { reasoning_content: echoedReasoning } : {}),
				});
			} else if (images.length > 0) {
				// Multimodal user message: text first, then images (OpenAI content-parts format).
				const content: OpenAiContentPart[] = [];
				if (text) {
					content.push({ type: 'text', text });
				}
				out.push({ role, content: [...content, ...images] });
			} else if (text) {
				// VS Code has no explicit system role here; system prompts typically arrive as the first User message.
				out.push({ role, content: text });
			}
		}
		return out;
	}
}

export function activate(context: vscode.ExtensionContext): void {
	const provider = new OpenAiCompatibleProvider(context);
	context.subscriptions.push(
		vscode.lm.registerLanguageModelChatProvider(VENDOR, provider),
		{ dispose: () => provider.deactivate() },
	);
	provider.activate();
}

export function deactivate(): void {}
