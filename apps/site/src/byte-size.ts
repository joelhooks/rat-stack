export const utf8Bytes = (text: string) =>
  new TextEncoder().encode(text).byteLength;

export const formatBytes = (bytes: number) => {
  if (bytes < 1000) {
    return `${bytes} B`;
  }

  if (bytes < 100_000) {
    return `${(bytes / 1000).toFixed(1)} KB`;
  }

  if (bytes < 1_000_000) {
    return `${Math.round(bytes / 1000)} KB`;
  }

  return `${(bytes / 1_000_000).toFixed(1)} MB`;
};

export const approximateTokens = (bytes: number) => {
  const tokens = bytes / 4;

  return tokens < 1000
    ? `about ${Math.round(tokens)} tokens`
    : `about ${Math.round(tokens / 1000)}k tokens`;
};
