// One forced tool call to Forge LLMs (D4: claude-haiku-5-5 only). Every LLM
// call in the app goes through callTool, which is also the budget gate: it
// reserves the call's worst case before sending and settles the real count.
import { chat, type Prompt } from '@forge/llm';
import { BudgetRefusedError, type Budget } from './budget';

export const MODEL = 'claude-haiku-5-5';

export type LlmChat = (prompt: Prompt) => ReturnType<typeof chat>;

export const defaultChat: LlmChat = (prompt) => chat(prompt);

export interface ToolSpec {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

/** Thrown when the call cost tokens but gave no usable answer; carries the spend. */
export class LlmAnswerError extends Error {
  constructor(
    message: string,
    readonly tokens: number,
  ) {
    super(message);
  }
}

export function toolPrompt(system: string, user: string, tool: ToolSpec, maxOutputTokens: number): Prompt {
  return {
    model: MODEL,
    max_completion_tokens: maxOutputTokens,
    messages: [
      { role: 'system', content: system },
      { role: 'user', content: user },
    ],
    tools: [{ type: 'function', function: tool }],
    tool_choice: { type: 'function', function: { name: tool.name } },
  };
}

/**
 * Worst-case tokens for a prompt: input at ~3 characters per token (English
 * averages ~4, so this over-reserves) plus the maximum output.
 */
export function worstCaseTokens(prompt: Prompt): number {
  const input = JSON.stringify({ messages: prompt.messages, tools: prompt.tools ?? [] }).length;
  return Math.ceil(input / 3) + (prompt.max_completion_tokens ?? 4096);
}

/**
 * Sends the prompt and returns the tool arguments (parsed) and the tokens used.
 * With a budget, the call is refused (BudgetRefusedError) unless its worst
 * case fits under today's cap, and the real count is recorded afterwards.
 */
export async function callTool(
  llm: LlmChat,
  prompt: Prompt,
  toolName: string,
  budget?: Budget,
): Promise<{ args: unknown; tokens: number }> {
  let reservation: Parameters<Budget['settle']>[0] | undefined;
  if (budget) {
    const granted = await budget.reserve(worstCaseTokens(prompt));
    if (!granted.ok) throw new BudgetRefusedError(granted.reason);
    reservation = granted.reservation;
  }

  // If the call itself throws, spend is unknown: the reservation stays, which
  // keeps the cap on the safe side.
  const response = await llm(prompt);
  const usage = response.usage;
  const tokens = usage?.total_tokens ?? (usage?.input_tokens ?? 0) + (usage?.output_tokens ?? 0);
  if (budget && reservation) await budget.settle(reservation, tokens);

  const call = response.choices.flatMap((c) => c.message.tool_calls ?? []).find((t) => t.function.name === toolName);
  if (!call) {
    const reason = response.choices[0]?.finish_reason ?? 'no choices';
    throw new LlmAnswerError(`model did not call ${toolName} (finish_reason: ${reason})`, tokens);
  }
  const raw = call.function.arguments as unknown;
  try {
    return { args: typeof raw === 'string' ? JSON.parse(raw) : raw, tokens };
  } catch {
    throw new LlmAnswerError(`${toolName} arguments are not JSON`, tokens);
  }
}
