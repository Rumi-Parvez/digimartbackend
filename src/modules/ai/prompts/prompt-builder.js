/** Build the contents array sent to the provider from stored history + the new message. */

const MAX_HISTORY_CHARS = 24000;

export function buildContents({ history = [], message, maxHistoryMessages = 15 }) {
  const recent = (Array.isArray(history) ? history : [])
    .filter((m) => m && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string' && m.content.trim())
    .slice(-Math.max(1, maxHistoryMessages));

  // Trim oldest messages if the accumulated history is too large.
  let totalChars = recent.reduce((sum, m) => sum + m.content.length, 0);
  const trimmed = [...recent];
  while (trimmed.length > 1 && totalChars > MAX_HISTORY_CHARS) {
    const removed = trimmed.shift();
    totalChars -= removed.content.length;
  }

  const contents = trimmed.map((m) => ({
    role: m.role === 'assistant' ? 'model' : 'user',
    parts: [{ text: m.content }],
  }));

  contents.push({ role: 'user', parts: [{ text: message }] });

  // Gemini-style endpoints expect the first content to be a user turn.
  while (contents.length > 1 && contents[0].role !== 'user') contents.shift();

  return contents;
}

/** Normalize common formatting artifacts from small models. */
export function normalizeAssistantReply(text) {
  if (typeof text !== 'string') return '';
  return text
    .replace(/^\s*(assistant|model)\s*:\s*/i, '')
    .replace(/\r\n/g, '\n')
    .trim()
    .slice(0, 12000);
}
