// One forced tool call to Forge LLMs (D4: claude-haiku-5-5 only). Shared by
// M2 extraction and M3 supersession so both count tokens the same way.
import { chat, type Prompt } from '@forge/llm';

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

/** Sends the prompt and returns the tool arguments (parsed) and the tokens used. */
export async function callTool(llm: LlmChat, prompt: Prompt, toolName: string): Promise<{ args: unknown; tokens: number }> {
  const response = await llm(prompt);
  const usage = response.usage;
  const tokens = usage?.total_tokens ?? (usage?.input_tokens ?? 0) + (usage?.output_tokens ?? 0);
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
