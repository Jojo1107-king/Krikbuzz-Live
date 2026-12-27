export type GeminiErrorCode =
  | "unavailable"
  | "timeout"
  | "rate_limited"
  | "credentials_invalid"
  | "provider_error"
  | "invalid_response";

export interface GeminiRequestOptions {
  apiKey?: string;
  model?: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

export interface GeminiPrompt {
  systemInstruction: string;
  prompt: string;
  generationConfig?: Record<string, unknown>;
}

export class GeminiRequestError extends Error {
  constructor(readonly code: GeminiErrorCode) {
    super("Gemini request failed");
  }
}

function extractText(payload: unknown): string | null {
  if (typeof payload !== "object" || payload === null) return null;
  const candidates = (payload as { candidates?: unknown }).candidates;
  if (!Array.isArray(candidates)) return null;
  const first = candidates[0] as { content?: { parts?: unknown } } | undefined;
  const parts = first?.content?.parts;
  if (!Array.isArray(parts)) return null;
  const text = parts
    .map((part) =>
      typeof part === "object" && part !== null && "text" in part
        ? (part as { text?: unknown }).text
        : undefined,
    )
    .filter((part): part is string => typeof part === "string")
    .join("")
    .trim();
  return text || null;
}

export async function generateGeminiText(
  prompt: GeminiPrompt,
  options: GeminiRequestOptions = {},
): Promise<string> {
  const apiKey = (options.apiKey ?? process.env.GEMINI_API_KEY)?.trim();
  if (!apiKey) throw new GeminiRequestError("unavailable");

  const model = options.model?.trim() || process.env.GEMINI_MODEL?.trim() || "gemini-1.5-flash";
  const configuredTimeout = options.timeoutMs ?? Number(process.env.GEMINI_REQUEST_TIMEOUT_MS);
  const timeoutMs =
    Number.isFinite(configuredTimeout) && configuredTimeout > 0 ? configuredTimeout : 5_000;
  const fetchImpl = options.fetchImpl ?? fetch;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  try {
    let response: Response;
    try {
      response = await fetchImpl(
        `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-goog-api-key": apiKey,
          },
          body: JSON.stringify({
            systemInstruction: { parts: [{ text: prompt.systemInstruction }] },
            contents: [{ role: "user", parts: [{ text: prompt.prompt }] }],
            ...(prompt.generationConfig === undefined
              ? {}
              : { generationConfig: prompt.generationConfig }),
          }),
          signal: controller.signal,
        },
      );
    } catch {
      throw new GeminiRequestError(controller.signal.aborted ? "timeout" : "unavailable");
    }

    if (response.status === 429) throw new GeminiRequestError("rate_limited");
    if (response.status === 401 || response.status === 403) {
      throw new GeminiRequestError("credentials_invalid");
    }
    if (!response.ok) {
      throw new GeminiRequestError(response.status >= 500 ? "unavailable" : "provider_error");
    }

    let payload: unknown;
    try {
      payload = await response.json();
    } catch {
      throw new GeminiRequestError("invalid_response");
    }
    const text = extractText(payload);
    if (!text) throw new GeminiRequestError("invalid_response");
    return text;
  } finally {
    clearTimeout(timer);
  }
}
