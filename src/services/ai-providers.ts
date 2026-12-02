// The AI services a show can use for its writing jobs, and the models each one offers. A show picks
// a service and a model per job (writing the script, suggesting news sources, choosing video clips);
// the keys are saved once in the global Settings.
import { config } from "../config";
import type { AiChoice, AiJob, AiProvider } from "../show-types";
import { store, type SecretName } from "../store";

export type ProviderInfo = {
  label: string;
  /** The saved key this service needs. */
  secret: SecretName;
  /** Where its API answers; the environment variable replaces it (for a proxy or a test). */
  baseUrl: () => string;
  /** The model used when a show picks the service but no model. */
  defaultModel: () => string;
  /** Models offered when the live list cannot be fetched. */
  known: string[];
  about: string;
};

const trimUrl = (u: string) => u.replace(/\/+$/, "");

export const PROVIDERS: Record<AiProvider, ProviderInfo> = {
  anthropic: {
    label: "Anthropic (Claude)",
    secret: "anthropicKey",
    baseUrl: () => trimUrl(process.env.ANTHROPIC_BASE_URL || "https://api.anthropic.com/v1"),
    // The model the app has always written with; ANTHROPIC_MODEL replaces it for every show that picks none.
    defaultModel: () => process.env.ANTHROPIC_MODEL || "claude-sonnet-4-5",
    known: ["claude-sonnet-4-5", "claude-opus-5-5", "claude-sonnet-5-5", "claude-haiku-5-5", "claude-fable-5-2", "claude-opus-5", "claude-sonnet-5", "claude-opus-4-8", "claude-sonnet-4-6", "claude-haiku-4-5"],
    about: "The Claude models.",
  },
  openai: {
    label: "OpenAI (GPT)",
    secret: "openaiKey",
    baseUrl: () => trimUrl(process.env.OPENAI_BASE_URL || "https://api.openai.com/v1"),
    defaultModel: () => process.env.OPENAI_MODEL || "gpt-4.1",
    known: ["gpt-4.1", "gpt-4.1-mini", "gpt-4o", "gpt-4o-mini", "gpt-5", "gpt-5-mini", "gpt-5.1", "o3", "o4-mini"],
    about: "The GPT models.",
  },
  venice: {
    label: "Venice",
    secret: "veniceKey",
    baseUrl: () => trimUrl(process.env.VENICE_BASE_URL || "https://api.venice.ai/api/v1"),
    defaultModel: () => process.env.VENICE_MODEL || "venice-uncensored-1-2",
    known: ["venice-uncensored-1-2", "deepseek-v4-1-flash", "qwen-3-8-flash", "z-ai-glm-5-3-flash", "kimi-k2-6"],
    about: "Many open and closed models in one place; the list comes live from Venice.",
  },
};

export const JOB_LABEL: Record<AiJob, string> = {
  write: "writing the script",
  sources: "suggesting news sources",
  footage: "choosing video clips and photos",
};

/** The service and model a choice comes to: Anthropic and its default model when nothing is chosen. */
export function resolveChoice(choice?: Partial<AiChoice>): { provider: AiProvider; model: string; info: ProviderInfo } {
  const provider = choice?.provider && choice.provider in PROVIDERS ? choice.provider : "anthropic";
  const info = PROVIDERS[provider];
  return { provider, model: choice?.model?.trim() || info.defaultModel(), info };
}

/** "OpenAI (GPT) · gpt-4.1", for pages and run records. */
export function choiceText(choice?: Partial<AiChoice>): string {
  const r = resolveChoice(choice);
  return `${r.info.label} · ${r.model}`;
}

const LIST_TTL_MS = 10 * 60_000;
const lists = new Map<AiProvider, { at: number; models: string[] }>();

/** The known models first in their order, then the rest by name, without repeats. */
const merge = (known: string[], live: string[]) => [...new Set([...known.filter((m) => live.includes(m)), ...live.slice().sort(), ...(live.length ? [] : known)])];

async function fetchModels(provider: AiProvider, key: string | undefined): Promise<string[] | undefined> {
  const info = PROVIDERS[provider];
  const signal = AbortSignal.timeout(8000);
  try {
    if (provider === "anthropic") {
      if (!key) return undefined;
      const res = await fetch(`${info.baseUrl()}/models?limit=100`, { headers: { "x-api-key": key, "anthropic-version": "2023-06-01" }, signal });
      if (!res.ok) return undefined;
      const body = (await res.json()) as { data?: { id: string }[] };
      // The dateless name covers each dated snapshot; keep the list short.
      return [...new Set((body.data ?? []).map((m) => m.id).filter((id) => id.startsWith("claude-")).map((id) => id.replace(/-\d{8}$/, "")))];
    }
    if (provider === "openai") {
      if (!key) return undefined;
      const res = await fetch(`${info.baseUrl()}/models`, { headers: { authorization: `Bearer ${key}` }, signal });
      if (!res.ok) return undefined;
      const body = (await res.json()) as { data?: { id: string }[] };
      return (body.data ?? [])
        .map((m) => m.id)
        .filter((id) => /^(gpt-4o|gpt-4\.1|gpt-5|o3|o4)/.test(id))
        .filter((id) => !/(audio|realtime|transcribe|tts|search|image|codex|embedding|moderation|deep-research)/.test(id));
    }
    // Venice's model list is public; a key only widens it.
    const res = await fetch(`${info.baseUrl()}/models`, { headers: key ? { authorization: `Bearer ${key}` } : {}, signal });
    if (!res.ok) return undefined;
    const body = (await res.json()) as { data?: { id: string; type?: string; model_spec?: { offline?: boolean } }[] };
    return (body.data ?? []).filter((m) => (m.type ?? "text") === "text" && !m.model_spec?.offline).map((m) => m.id);
  } catch {
    return undefined;
  }
}

/** The models to offer for a service, with whether the list came live from the service. Kept for ten minutes. */
export async function listModels(provider: AiProvider): Promise<{ models: string[]; live: boolean }> {
  const info = PROVIDERS[provider];
  // The trial with stand-in services never calls out.
  if (config.fake) return { models: info.known, live: false };
  const kept = lists.get(provider);
  if (kept && Date.now() - kept.at < LIST_TTL_MS) return { models: kept.models, live: true };
  const live = await fetchModels(provider, await store.secret(info.secret).catch(() => undefined));
  if (!live?.length) return { models: info.known, live: false };
  const models = merge(info.known, live);
  lists.set(provider, { at: Date.now(), models });
  return { models, live: true };
}

/** The models to show at once, without waiting for the service: the last list fetched, or the known ones. */
export const modelsNow = (provider: AiProvider): string[] => lists.get(provider)?.models ?? PROVIDERS[provider].known;
