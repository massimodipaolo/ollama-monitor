/**
 * The thinking level of a request, as Ollama wrote it into the prompt: the runner gets it in no other way, and shows the prompt only when it
 * runs with LLAMA_SERVER_SLOTS_DEBUG=1. Each family of models has its own wording (`model/renderers` in Ollama's source). Only the level is
 * kept. The rules look at the frame around the messages and not just for the words, because a message can quote them.
 */
type Rule = (prompt: string) => string | null | undefined;

const INKLING: Record<string, string> = { '0': 'off', '0.1': 'minimal', '0.2': 'low', '0.7': 'medium', '0.9': 'high', '0.99': 'max' };
const GLIMMER: Record<string, string> = { none: 'off', '8': 'low', '32': 'medium', '256': 'high', '512': 'xhigh' };
const DEEPSEEK: Record<string, string> = { '50': 'low', '75': 'high', '100': 'max' };

/** The first message of a prompt that starts with `open`, up to `close`. */
const first = (prompt: string, open: string, close: string) => {
  if (!prompt.startsWith(open)) return null;
  const end = prompt.indexOf(close);
  return prompt.slice(open.length, end < 0 ? undefined : end);
};

/** undefined: not this family. */
const RULES: Rule[] = [
  // Nemochonk: a block right before the first message of the user.
  (prompt) => (prompt.startsWith('<s>') ? /\[MODEL_SETTINGS\]\{"reasoning_effort": "(\w+)"\}\[\/MODEL_SETTINGS\]\[INST\]/.exec(prompt)?.[1] : undefined),
  // Qwen 4, and Qwen 3.8 except for its medium.
  (prompt) => /^<\|im_start\|>system\nReasoning effort is set to (\w+)\./.exec(prompt)?.[1],
  // GLM 5.3
  (prompt) => /^\[gMASK\]<sop><\|system\|>Reasoning Effort: (\w+)/.exec(prompt)?.[1]?.toLowerCase(),
  // DeepSeek 4.1, unless it is off
  (prompt) => {
    const budget = /^(?:<｜begin▁of▁sentence｜>)?<｜System｜>Reasoning Effort: (\d+) \(range/.exec(prompt)?.[1];
    return budget && (DEEPSEEK[budget] ?? budget);
  },
  // Inkling 2: a message of its own.
  (prompt) => {
    const effort = prompt.startsWith('<|message_') ? /<\|message_system\|><\|content_text\|>Thinking effort level: ([\d.]+)<\|end_message\|>/.exec(prompt)?.[1] : undefined;
    return effort && (INKLING[effort] ?? effort);
  },
  // Glimmer: after the system prompt of the request, in the same message.
  (prompt) => {
    const strength = [...(first(prompt, '<|start|>system<|message|>', '<|eot|>') ?? '').matchAll(/\n\nReasoning strength: (\w+)\./g)].at(-1)?.[1];
    return strength && (GLIMMER[strength] ?? strength);
  },
  // gpt-oss: the same frame; it says nothing when thinking is off.
  (prompt) => {
    const system = first(prompt, '<|start|>system<|message|>You are ChatGPT', '<|end|>');
    return system === null ? undefined : (/\n\nReasoning: (\w+)/.exec(system)?.[1] ?? 'off');
  },
  // Gemma 4
  (prompt) => (/^<bos><\|turn>/.test(prompt) ? (prompt.startsWith('<bos><|turn>system\n<|think|>') ? 'on' : 'off') : undefined),
  // The others that can switch it open the answer with a thought, or with one that is already closed.
  (prompt) => {
    const end = prompt.slice(-60).trimEnd();
    if (/(<\/think>|<\|END_THINKING\|>)$/.test(end)) return 'off';
    if (!/(<think>|<\|START_THINKING\|>)$/.test(end)) return undefined;
    return prompt.startsWith('<|im_start|>') && prompt.includes('\n\n{reasoning effort: efficient}<|im_end|>') ? 'medium' : 'on'; // Nemotron 3.5
  },
];

/** null when the prompt does not say it in a way known here. */
export function thinkingLevel(prompt: string): string | null {
  for (const rule of RULES) {
    const level = rule(prompt);
    if (level) return level.slice(0, 20);
  }
  return null;
}
