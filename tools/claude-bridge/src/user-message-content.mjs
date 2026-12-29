// The one shape of a user message: her pictures first, then the text.
export function userMessageContent(text, images = []) {
  return [
    ...images.map(({ mimeType, data }) => ({ type: 'image', source: { type: 'base64', media_type: mimeType, data } })),
    { type: 'text', text },
  ];
}

// Claude Code saves where it stored a message's pictures as a record of its
// own, right behind the message. It is part of that input, not a new one.
export function isImageSourceNotice(entry) {
  const content = entry?.message?.content;
  return entry?.type === 'user' && entry.isMeta === true && entry.turnCompanion === true
    && Array.isArray(content) && content.length > 0
    && content.every(block => block?.type === 'text' && typeof block.text === 'string'
      && block.text.startsWith('[Image: source: '));
}

export function isPlainUserInput(content) {
  return typeof content === 'string' || (Array.isArray(content) && content.length > 0
    && content.every(block => (block?.type === 'text' && typeof block.text === 'string') || block?.type === 'image'));
}
