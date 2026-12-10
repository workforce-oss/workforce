export const mockModels = [
    "mock",
]

export const openAIModels = [
    "gpt-4o",
    "gpt-4o-mini",
    "gpt-4-turbo",
    "gpt-4-0125-preview",
    "gpt-4.1",
    "gpt-4.1-mini",
    "gpt-4.1-nano",
    "gpt-3.5-turbo",
    "gpt-3.5-turbo-instruct",
]

export const openAIRealtimeModels = [
    "gpt-realtime-1.5",
    "gpt-realtime-mini",
]

export const anthropicModels = [
    "claude-opus-4-7",
    "claude-sonnet-4-6",
    "claude-haiku-4-5",
    "claude-haiku-4-5-20251001",
    "claude-opus-4-20250514",
    "claude-sonnet-4-20250514",
    "claude-sonnet-4-5-20250929",
    "claude-3-7-sonnet-latest",
    "claude-3-5-haiku-latest",
]

export const groqModels = [
    "groq/compound",
    "groq/compound-mini",
    "openai/gpt-oss-120b",
    "openai/gpt-oss-20b",
    "llama-3.3-70b-versatile",
    "llama-3.1-8b-instant",
    "meta-llama/llama-4-scout-17b-16e-instruct",
    "qwen/qwen3-32b",
]

export const googleModels = [
    "gemini-2.5-pro",
    "gemini-2.5-flash",
    "gemini-2.5-flash-lite",
    "gemini-2.0-flash",
    "gemini-3-pro-preview",
    "gemini-3-flash-preview",
]

// The subscriptions a registered machine can run turns with, named by provider.
export const subscriptionProviders = ["google", "openai", "anthropic"] as const;

export type SubscriptionProvider = typeof subscriptionProviders[number];

export const subscriptionModels = {
    "subscription-google": "google",
    "subscription-openai": "openai",
    "subscription-anthropic": "anthropic",
} as const;

// Subscriptions whose CLI runs each task as a harness session on the worker's machine. The others answer turn by turn.
export const subscriptionHarnesses: Partial<Record<keyof typeof subscriptionModels, "claude" | "codex">> = {
    "subscription-anthropic": "claude",
    "subscription-openai": "codex",
};
