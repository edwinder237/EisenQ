// What the browser may know about a saved key or calendar feed: whether there
// is one, and its last four characters so a person can tell which one it is.
// The value itself stays on the server (GET /api/settings).

export type SecretStatus = { configured: boolean; last4: string };

export const NOT_CONFIGURED: SecretStatus = { configured: false, last4: "" };

// A short value would be mostly revealed by its last four characters.
const MIN_LENGTH_FOR_HINT = 12;

export function secretStatus(plain: string | null | undefined): SecretStatus {
  const value = plain?.trim() ?? "";
  if (!value) return NOT_CONFIGURED;
  return { configured: true, last4: value.length >= MIN_LENGTH_FOR_HINT ? value.slice(-4) : "" };
}

/**
 * A calendar feed's status. Feeds often end in a fixed file name (Google's
 * /basic.ics, Outlook's /calendar.ics), so the last four characters come from
 * just before it: the feed's own secret part, which tells feeds apart.
 */
export function icalFeedStatus(url: string): SecretStatus {
  return secretStatus(url.trim().replace(/\/[^/?#]*\.ics$/i, "").replace(/\/+$/, ""));
}

/** "configured · …1a2b", for the Settings screen. */
export function secretLabel(status: SecretStatus): string {
  if (!status.configured) return "";
  return status.last4 ? `configured · …${status.last4}` : "configured";
}

/**
 * What Save sends for one key field. The field's draft is what was typed
 * ("" when untouched), or null once the person removed the saved key.
 * Returns the new key, "" to clear it, or undefined to leave it as it is.
 */
export function keyChange(draft: string | null, saved: SecretStatus): string | undefined {
  if (draft === null) return saved.configured ? "" : undefined;
  const typed = draft.trim();
  return typed ? typed : undefined;
}

/** The status a key will have once `change` is saved. */
export function statusAfter(change: string | undefined, saved: SecretStatus): SecretStatus {
  return change === undefined ? saved : secretStatus(change);
}
