import { optionalEnv, requireEnv } from "./env";
import { fetchWithRetry } from "./http";

const OPENROUTER_API_URL = "https://openrouter.ai/api/v1/chat/completions";

// scoring.md §3: requests have a timeout and one retry on timeout/5xx/429.
const REQUEST_TIMEOUT_MS = 15_000;

// scoring.md §3: output is a small JSON object (score float + 1-3 sentences).
// 600 tokens gives headroom so reasoning + JSON never truncates mid-object,
// while still bounding OpenRouter credit reservation (omitting max_tokens
// defaults to 65535 and triggers 402 errors on low balances).
const DEFAULT_MAX_TOKENS = 600;

export type AiFailureReason =
  | "quota_exceeded"
  | "provider_rate_limit"
  | "provider_error"
  | "malformed_response"
  | "timeout"
  | "unknown";

export class OpenRouterError extends Error {
  constructor(
    message: string,
    readonly reason: AiFailureReason,
    // Present when OpenRouter returned a 2xx with token usage but the body
    // was otherwise unusable (missing/invalid content) -- those tokens were
    // still billed, so callers can count them in cost tracking even though
    // the call itself failed.
    readonly usage?: TokenUsage,
  ) {
    super(message);
    this.name = "OpenRouterError";
  }
}

export interface OpenRouterMessage {
  role: "system" | "user";
  content: string;
}

export interface OpenRouterJsonRequest {
  messages: OpenRouterMessage[];
  schemaName: string;
  schema: Record<string, unknown>;
}

export interface TokenUsage {
  promptTokens: number | null;
  completionTokens: number | null;
}

export interface OpenRouterJsonResult {
  payload: unknown;
  usage: TokenUsage;
}

interface OpenRouterChatResponse {
  provider?: string;
  choices?: { finish_reason?: string; message?: { content?: string } }[];
  usage?: {
    prompt_tokens?: number;
    completion_tokens?: number;
  };
}

function classifyStatus(status: number): AiFailureReason {
  if (status === 402) return "quota_exceeded";
  if (status === 429) return "provider_rate_limit";
  if (status >= 500) return "provider_error";
  return "unknown";
}

// Shared request/error-handling core for both callOpenRouterJson (schema-
// constrained, scoring/role-expansion) and callOpenRouterCompletion (plain
// text, llmClient.ts's "openrouter" provider, decisions.md AD-42) — same
// endpoint, auth, retry, and failure-classification behavior either way;
// only the request body's response_format and the returned content's shape
// (parsed JSON vs. raw text) differ per caller.
async function sendOpenRouterRequest(
  apiKey: string,
  model: string,
  maxTokens: number,
  body: Record<string, unknown>,
): Promise<{ content: string; usage: TokenUsage; finishReason: string | null; provider: string | null }> {
  try {
    const response = await fetchWithRetry(
      OPENROUTER_API_URL,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${apiKey}`,
        },
        body: JSON.stringify(body),
      },
      { timeoutMs: REQUEST_TIMEOUT_MS },
    );

    if (!response.ok) {
      const errorBody = await response.text().catch(() => "");
      const reason = classifyStatus(response.status);
      console.warn(`[openrouter] model=${model} max_tokens=${maxTokens} status=${response.status} reason=${reason}`);
      throw new OpenRouterError(
        `OpenRouter request failed with status ${response.status}${errorBody ? `: ${errorBody.slice(0, 500)}` : ""}`,
        reason,
      );
    }

    const responseBody = (await response.json()) as OpenRouterChatResponse;
    const usage: TokenUsage = {
      promptTokens: responseBody.usage?.prompt_tokens ?? null,
      completionTokens: responseBody.usage?.completion_tokens ?? null,
    };
    const choice = responseBody.choices?.[0];
    const finishReason = choice?.finish_reason ?? null;
    const provider = responseBody.provider ?? null;

    const content = choice?.message?.content;
    if (!content) {
      console.warn(
        `[openrouter] model=${model} max_tokens=${maxTokens} status=200 reason=malformed_response finish_reason=${finishReason ?? "unknown"} completion_tokens=${usage.completionTokens ?? "unknown"} provider=${provider ?? "unknown"}`,
      );
      throw new OpenRouterError("OpenRouter response missing message content", "malformed_response", usage);
    }

    return { content, usage, finishReason, provider };
  } catch (err) {
    if (err instanceof OpenRouterError) throw err;
    const reason: AiFailureReason = err instanceof Error && err.name === "AbortError" ? "timeout" : "unknown";
    console.warn(`[openrouter] model=${model} max_tokens=${maxTokens} reason=${reason}`);
    throw new OpenRouterError(err instanceof Error ? err.message : String(err), reason);
  }
}

// Issues a single OpenRouter chat completion request constrained to a JSON
// schema. Returns the parsed JSON payload and token usage from the response.
// Throws OpenRouterError on timeout/non-2xx (after fetchWithRetry's one retry
// on 5xx/429) or a malformed response — callers decide how to handle failure
// (scoring.md §3 vs role expansion fallback).
export async function callOpenRouterJson(request: OpenRouterJsonRequest): Promise<OpenRouterJsonResult> {
  const apiKey = requireEnv("OPENROUTER_API_KEY");
  const model = requireEnv("OPENROUTER_MODEL");
  const maxTokens = Number(optionalEnv("OPENROUTER_MAX_TOKENS", String(DEFAULT_MAX_TOKENS)));

  const { content, usage, finishReason, provider } = await sendOpenRouterRequest(apiKey, model, maxTokens, {
    model,
    messages: request.messages,
    max_tokens: maxTokens,
    temperature: 0,
    response_format: {
      type: "json_schema",
      json_schema: { name: request.schemaName, strict: true, schema: request.schema },
    },
  });

  try {
    return { payload: JSON.parse(content) as unknown, usage };
  } catch {
    const preview = content.slice(0, 200).replace(/[\r\n]+/g, " ");
    console.warn(
      `[openrouter] model=${model} max_tokens=${maxTokens} status=200 reason=malformed_response finish_reason=${finishReason ?? "unknown"} completion_tokens=${usage.completionTokens ?? "unknown"} provider=${provider ?? "unknown"} content_prefix=${preview}`,
    );
    throw new OpenRouterError("OpenRouter response content is not valid JSON", "malformed_response", usage);
  }
}

export interface OpenRouterCompletionRequest {
  messages: OpenRouterMessage[];
  model: string;
  maxTokens: number;
  // Requests OpenRouter/the underlying model's loose JSON-object mode (no
  // schema) rather than callOpenRouterJson's strict json_schema constraint —
  // llmClient.ts's callers (resume suggestions, application drafts, careers
  // extraction) already parse leniently (lenientJson.ts) regardless.
  jsonMode?: boolean;
}

export interface OpenRouterCompletionResult {
  text: string;
  usage: TokenUsage;
}

// Plain (non-schema-constrained) chat completion, added for AD-42: routes
// llmClient.ts's default "openrouter" provider through this same client/key
// instead of requiring a second provider's API key for resume
// suggestions/application drafts/careers-page extraction.
export async function callOpenRouterCompletion(request: OpenRouterCompletionRequest): Promise<OpenRouterCompletionResult> {
  const apiKey = requireEnv("OPENROUTER_API_KEY");

  const { content, usage } = await sendOpenRouterRequest(apiKey, request.model, request.maxTokens, {
    model: request.model,
    messages: request.messages,
    max_tokens: request.maxTokens,
    ...(request.jsonMode ? { response_format: { type: "json_object" } } : {}),
  });

  return { text: content, usage };
}
