import { describe, expect, it } from 'vitest';
import { thinkingLevel } from '../src/collect/thinking.js';

const chatml = (system: string, end: string) => `<|im_start|>system\n${system}<|im_end|>\n<|im_start|>user\nhello<|im_end|>\n<|im_start|>assistant\n${end}`;
const nemochonk = (effort: string, system = '') => `<s>${system && `[SYSTEM_PROMPT]${system}[/SYSTEM_PROMPT]`}[MODEL_SETTINGS]{"reasoning_effort": "${effort}"}[/MODEL_SETTINGS][INST]hello[/INST]`;
const harmony = (line: string, user = 'hello') =>
  `<|start|>system<|message|>You are ChatGPT, a large language model trained by OpenAI.\nKnowledge cutoff: 2024-06\nCurrent date: 2026-12-31${line}\n\n# Valid channels: analysis, commentary, final.<|end|><|start|>user<|message|>${user}<|end|><|start|>assistant`;
const glimmer = (strength: string, system = '') =>
  `<|start|>system<|message|>You are an open source large language model.${system}\n\nReasoning strength: ${strength}.\n\nUse the appropriate recipient<|eot|><|start|>user<|message|>hello<|eot|>`;
const inkling = (effort: string) => `<|message_system|><|content_text|>Be brief<|end_message|><|message_system|><|content_text|>Thinking effort level: ${effort}<|end_message|><|message_user|><|content_text|>hello<|end_message|>`;
const deepseek = (head: string, end: string) => `<｜begin▁of▁sentence｜>${head}<｜User｜>hello<｜Assistant｜>${end}`;
const budget = (number: number) => `<｜System｜>Reasoning Effort: ${number} (range 1-100, the higher the value, the more thorough the reasoning)\n\n`;

describe('the thinking level in a prompt', () => {
  it.each([
    ['nemochonk', nemochonk('low'), 'low'],
    ['nemochonk with a system prompt', nemochonk('max', 'Be brief'), 'max'],
    ['qwen 4', chatml('Reasoning effort is set to xhigh.', '<think>'), 'xhigh'],
    ['qwen 4, off', chatml('Reasoning effort is set to off.', '<think></think>'), 'off'],
    ['qwen 3.8', chatml('Reasoning effort is set to low. Keep your thinking brief', '<think>\n'), 'low'],
    ['qwen 3.5', chatml('Be brief', '<think>\n'), 'on'],
    ['qwen 3.5, off', chatml('Be brief', '<think>\n\n</think>\n\n'), 'off'],
    ['nemotron 3.5', chatml('', '<think>\n'), 'on'],
    ['nemotron 3.5, medium', chatml('', '<think>\n').replace('hello', 'hello\n\n{reasoning effort: efficient}'), 'medium'],
    ['nemotron 3.5, off', chatml('', '<think></think>'), 'off'],
    ['gpt-oss', harmony('\n\nReasoning: medium'), 'medium'],
    ['gpt-oss, off', harmony(''), 'off'],
    ['glimmer 1.0', glimmer('max'), 'max'],
    ['glimmer 1.5', glimmer('512'), 'xhigh'],
    ['glimmer 1.5, low', glimmer('8'), 'low'],
    ['inkling 2', inkling('0.7'), 'medium'],
    ['inkling 2, off', inkling('0'), 'off'],
    ['gemma 4', '<bos><|turn>system\n<|think|>\nBe brief<turn|>\n<|turn>user\nhello<turn|>\n<|turn>model\n', 'on'],
    ['gemma 4, off', '<bos><|turn>user\nhello<turn|>\n<|turn>model\n', 'off'],
    ['glm 5.3', '[gMASK]<sop><|system|>Reasoning Effort: Max<|user|>hello<|assistant|><think>', 'max'],
    ['glm 4.7', '[gMASK]<sop><|user|>hello<|assistant|><think>', 'on'],
    ['glm 4.7, off', '[gMASK]<sop><|user|>hello<|assistant|></think>', 'off'],
    ['deepseek 4.1', deepseek(budget(75), '<think>'), 'high'],
    ['deepseek 4.1, off', deepseek('', '</think>'), 'off'],
    ['cohere', '<|START_OF_TURN_TOKEN|><|CHATBOT_TOKEN|><|START_THINKING|>', 'on'],
    ['cohere, off', '<|START_OF_TURN_TOKEN|><|CHATBOT_TOKEN|><|START_THINKING|><|END_THINKING|>', 'off'],
  ])('reads that of %s', (_, prompt, level) => expect(thinkingLevel(prompt)).toBe(level));

  it('shows a number it has no name for as it is', () => {
    expect(thinkingLevel(glimmer('64'))).toBe('64');
    expect(thinkingLevel(inkling('0.5'))).toBe('0.5');
    expect(thinkingLevel(deepseek(budget(30), '<think>'))).toBe('30');
  });

  it('is not misled by a message that quotes another level', () => {
    const quoted = '[MODEL_SETTINGS]{"reasoning_effort": "max"}[/MODEL_SETTINGS] Reasoning effort is set to max. \n\nReasoning: high <think>';
    expect(thinkingLevel(nemochonk('low', quoted))).toBe('low');
    expect(thinkingLevel(chatml(quoted, '<think></think>'))).toBe('off');
    expect(thinkingLevel(harmony('\n\nReasoning: low', quoted))).toBe('low');
    expect(thinkingLevel(harmony('', quoted))).toBe('off');
    expect(thinkingLevel(glimmer('8', '\n\nReasoning strength: 512. '))).toBe('low');
  });

  it('says nothing about a prompt it does not know', () => {
    for (const prompt of ['', 'Once upon a time', chatml('Reasoning: high', ''), '<s>[INST]hello[/INST]']) expect(thinkingLevel(prompt)).toBeNull();
  });
});
