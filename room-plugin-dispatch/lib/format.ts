const opaqueId = /(?<![a-z\d.])(?:(?:thr|arun)_[a-z\d][a-z\d-]{2,}|auto_p_[a-z\d]{5,}|(?:auto|proj|env)_(?=[a-z\d-]*\d)[a-z\d-]{6,}|[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12})(?![a-z\d])/gi;
const terminalControl = /\x1b\[[0-?]*[ -/]*[@-~]|[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g;

export function redactIds(text: string): string {
  const plain = text.replace(terminalControl, " ");
  const redacted = plain.replace(opaqueId, "");
  if (plain === redacted) return plain.replace(/\s+/g, " ").trim();
  return redacted
    .replace(/\(\s*\)|\[\s*\]|\{\s*\}|<\s*>|"\s*"|'\s*'/g, "")
    .replace(/(^|\s)[*_~`]+(?=\s|$)/g, "$1")
    .replace(/\s+/g, " ")
    .replace(/\s+([,.;:!?])/g, "$1")
    .replace(/([,;:])(?:\s*[,;:])+/g, "$1")
    .trim();
}

export function summarizeAssistantText(text: string | null | undefined): string {
  let fence: string | undefined;
  for (const rawLine of (text ?? "").split(/\r?\n/)) {
    const line = rawLine.trim();
    const marker = /^(`{3,}|~{3,})(.*)$/.exec(line);
    if (marker) {
      if (!fence) fence = marker[1];
      else if (marker[1].startsWith(fence) && !marker[2].trim()) fence = undefined;
      continue;
    }
    if (fence || /^\[[^\]]+\]:/.test(line)) continue;
    const plain = redactIds(line.replace(/^(?:>\s*)+/, "")
      .replace(/^(?:#{1,6}|[-+*]|\d+\.)\s+/, "")
      .replace(/!?\[([^\]]*)\]\((?:[^()]|\([^()]*\))*\)/g, "$1")
      .replace(/!?\[([^\]]+)\]\[[^\]]*\]/g, "$1")
      .replace(/(\*\*|__|~~|`|\*)(\S(?:.*?\S)?)\1/g, "$2")
      .replace(/(?<!\w)_([^_\s][^_]*)_(?!\w)/g, "$1"));
    if (/[\p{L}\p{N}]/u.test(plain)) return plain.length > 180 ? `${plain.slice(0, 179).trimEnd()}…` : plain;
  }
  return "";
}

export function parseDurationMs(input: string): number | null {
  const match = /^(\d{1,4})([mh])$/i.exec(input.trim());
  if (!match) return null;
  const minutes = Number(match[1]) * (match[2].toLowerCase() === "h" ? 60 : 1);
  return minutes >= 1 && minutes <= 1440 ? minutes * 60_000 : null;
}

export function humanizeError(error: string | null | undefined, category?: string | null): string {
  const message = (error ?? "").slice(0, 1000);
  if (category === "rate-limit" || /rate limit|too many requests|\b429\b/i.test(message)) return "The provider rate limit was reached.";
  if (category === "unauthorized" || /unauthori[sz]ed|invalid api key|\b40[13]\b/i.test(message)) return "The provider declined authentication or access.";
  if (category === "billing" || category === "budget-exceeded" || /quota|billing/i.test(message)) return "The provider quota or budget was reached.";
  if (category === "context-window-exceeded" || /context (?:window|length)/i.test(message)) return "The thread exceeded the provider’s context limit.";
  if (category === "connection-failed" || category === "stream-disconnected" || /timed? out|timeout|connection|network/i.test(message)) return "The connection to the provider failed.";
  if (category === "overloaded" || /overload|\b50[23]\b/i.test(message)) return "The provider was temporarily unavailable.";
  if (category === "policy" || category === "sandbox") return "The provider or runtime blocked the request.";
  return "The thread failed. Open it for details.";
}
