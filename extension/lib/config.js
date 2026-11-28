// Settings shared by the service worker, the side panel and the options page.

// www, not the bare domain: Clerk's production keys only work on eisenq.app and
// its subdomains, so any other address shows a blank sign-in page.
export const DEFAULT_APP_ORIGIN = "https://www.eisenq.app";

// Only these origins may hand this extension a token, and captures go only to
// them. externally_connectable in the manifest already restricts who can
// message us; this re-checks the sender.
const APP_ORIGINS = [/^https:\/\/(www\.)?eisenq\.app$/];

// http://localhost is trusted only in a dev build: the copy `pnpm extension:dev`
// writes, whose manifest lets localhost message the extension. The manifest in
// this folder doesn't, so the extension loaded from here never trusts it.
const LOCALHOST = /^http:\/\/localhost(:\d+)?$/;
const DEV_MATCH = "http://localhost/*";

export function isDevBuild() {
  return chrome.runtime.getManifest().externally_connectable?.matches?.includes(DEV_MATCH) ?? false;
}

// Same names, subtitles, numbering and colour tokens as the dashboard's matrix.
export const QUADRANTS = [
  { id: "urgent-important", name: "Do First", subtitle: "Urgent & Important", index: "01", color: "var(--q-do-first)" },
  { id: "important-not-urgent", name: "Schedule", subtitle: "Important & Not Urgent", index: "02", color: "var(--q-schedule)" },
  { id: "urgent-not-important", name: "Delegate", subtitle: "Urgent & Not Important", index: "03", color: "var(--q-delegate)" },
  { id: "not-urgent-not-important", name: "Eliminate", subtitle: "Not Urgent & Not Important", index: "04", color: "var(--q-eliminate)" },
];

// The app origin isn't secret, so it syncs. The token stays in local storage: it
// belongs to this one browser, and each browser connects (and is revoked) on its own.
// A saved origin this build doesn't trust (an old address, or localhost saved by a
// dev build in another browser) is ignored, so the token only ever goes to EisenQ.
export async function getAppOrigin() {
  const { appOrigin } = await chrome.storage.sync.get("appOrigin");
  const stored = (appOrigin || "").replace(/\/+$/, "");
  return stored && isTrustedOrigin(stored) ? stored : DEFAULT_APP_ORIGIN;
}

export async function getToken() {
  const { captureToken } = await chrome.storage.local.get("captureToken");
  return captureToken || null;
}

export function isTrustedOrigin(origin) {
  if (typeof origin !== "string") return false;
  return APP_ORIGINS.some((re) => re.test(origin)) || (LOCALHOST.test(origin) && isDevBuild());
}

export async function openConnectPage() {
  const origin = await getAppOrigin();
  await chrome.tabs.create({ url: new URL("/connect-extension", origin).toString() });
}
