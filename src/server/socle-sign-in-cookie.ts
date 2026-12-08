import "server-only";

// The cookie that holds the sign-in's one-time values while the person is at
// Socle's sign-in: sealed (encrypted) by ~/server/socle-connection, read only
// by the server, sent only to the callback, and gone after 10 minutes or as
// soon as it's read.

export const SIGN_IN_COOKIE = "socle_sign_in";

const base = {
  httpOnly: true,
  secure: true,
  sameSite: "lax", // sent when Socle's sign-in sends the browser back
  path: "/api/socle/callback",
} as const;

/** Set when the person leaves for Socle's sign-in. */
export const signInCookie = (sealed: string) => ({ ...base, name: SIGN_IN_COOKIE, value: sealed, maxAge: 600 });

/** Set on every answer of the callback: the values are used once. */
export const spentSignInCookie = () => ({ ...base, name: SIGN_IN_COOKIE, value: "", maxAge: 0 });
