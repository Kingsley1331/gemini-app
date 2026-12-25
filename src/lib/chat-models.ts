export type ChatModelProvider = "gemini" | "openai" | "anthropic";

export interface ChatModel {
  id: string;
  name: string;
  description: string;
  provider: ChatModelProvider;
}

export const DEFAULT_CHAT_MODEL_ID = "gemini-4-neon";

// Models offered in the Chat and Studio pickers. The chat API route picks the
// provider from the ID prefix ("gemini-", "gpt-", "claude-").
export const CHAT_MODELS: ChatModel[] = [
  // Gemini
  {
    id: "gemini-4-carbon",
    name: "Gemini Carbon",
    description: "Strongest Gemini reasoning model",
    provider: "gemini",
  },
  {
    id: "gemini-4-neon",
    name: "Gemini Neon",
    description: "Frontier intelligence, faster responses",
    provider: "gemini",
  },
  {
    id: "gemini-helium",
    name: "Gemini Helium",
    description: "Fast and efficient for everyday tasks",
    provider: "gemini",
  },
  {
    id: "gemini-3.5-flash-lite",
    name: "Gemini 3.5 Flash-Lite",
    description: "Low-cost, high-throughput",
    provider: "gemini",
  },
  {
    id: "gemini-3.1-pro-preview",
    name: "Gemini 3.1 Pro",
    description: "Previous-generation Pro model",
    provider: "gemini",
  },
  {
    id: "gemini-3-flash-preview",
    name: "Gemini 3 Flash",
    description: "Previous-generation Flash model",
    provider: "gemini",
  },
  // OpenAI
  {
    id: "gpt-6.3-astra",
    name: "GPT-6.3 Astra",
    description: "OpenAI flagship for the hardest projects",
    provider: "openai",
  },
  {
    id: "gpt-6.2-sol",
    name: "GPT-6.2 Sol",
    description: "Everyday coding and agentic work",
    provider: "openai",
  },
  {
    id: "gpt-6.1-terra",
    name: "GPT-6.1 Terra",
    description: "Fast, strong visual reasoning and writing",
    provider: "openai",
  },
  {
    id: "gpt-6-luna",
    name: "GPT-6 Luna",
    description: "Most cost-efficient OpenAI model",
    provider: "openai",
  },
  {
    id: "gpt-5.4-thinking",
    name: "GPT-5.4 Thinking",
    description: "Previous generation, high reasoning",
    provider: "openai",
  },
  {
    id: "gpt-5.2",
    name: "GPT-5.2",
    description: "Previous generation",
    provider: "openai",
  },
  // Anthropic
  {
    id: "claude-fable-5-2",
    name: "Claude Fable 5.2",
    description: "Demanding reasoning and long-horizon work",
    provider: "anthropic",
  },
  {
    id: "claude-opus-5-6",
    name: "Claude Opus 5.6",
    description: "Agentic coding and knowledge work",
    provider: "anthropic",
  },
  {
    id: "claude-sonnet-5-6",
    name: "Claude Sonnet 5.6",
    description: "Speed and intelligence balance",
    provider: "anthropic",
  },
  {
    id: "claude-haiku-5-5",
    name: "Claude Haiku 5.5",
    description: "Fastest Claude model",
    provider: "anthropic",
  },
  {
    id: "claude-opus-4-6",
    name: "Claude Opus 4.6",
    description: "Previous-generation Opus",
    provider: "anthropic",
  },
  {
    id: "claude-haiku-4-5",
    name: "Claude Haiku 4.5",
    description: "Previous-generation Haiku",
    provider: "anthropic",
  },
];
