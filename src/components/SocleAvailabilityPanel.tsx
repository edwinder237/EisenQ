"use client";

import { useCallback, useEffect, useState, type ReactNode } from "react";
import { format } from "date-fns";
import toast from "react-hot-toast";
import { useConfirm } from "~/components/ConfirmDialog";

// Settings → Integrations → Availability. A beta, shown to one account only.
//
// Three things to do here: Connect Socle, Connect calendar (up to 2 Google
// accounts) and Disconnect. Each goes through EisenQ's own routes under
// /api/socle, which call Socle from the server: the browser never calls
// Socle and never holds a Socle token. Connecting leaves the page and comes
// back (a full-page redirect, no popup).
//
// Nothing here is kept: an answer lives in this component's state and goes
// when Settings closes. The Google address typed below is sent once and
// forgotten, and the sign-in link is opened at once and never stored.
// Nothing runs on a timer: each request follows a press or this tab opening.

type CalendarSlot = 1 | 2;
type CalendarState = "none" | "waiting" | "connected" | "disconnected" | "unknown";
interface Status {
  connected: boolean;
  signInReady: boolean;
  calendars: { slot: CalendarSlot; state: CalendarState; lastReadAt: string | null }[] | null;
  /** Whether Socle's Availability has the person. Absent when Socle couldn't be asked. */
  registered?: boolean;
  error?: string;
}
interface FreeAnswer {
  from: string;
  to: string;
  status: "free" | "busy" | "unknown";
  reasons: string[];
  free: { start: string; end: string }[];
  conflicts: { reason: string; start: string; end: string; calendar: CalendarSlot | null }[];
  lastReadAt: string | null;
}

/** How the person came back from a sign-in: Socle's own, or Google's for a calendar. One word, and a fixed reason when it failed. */
export interface AvailabilityReturn {
  from: "socle" | "calendar";
  outcome: "connected" | "refused" | "failed";
  reason: string | null;
}

/** Reads the return's two parameters. Anything else in them is ignored. */
export function availabilityReturnFrom(params: URLSearchParams): AvailabilityReturn | null {
  for (const [from, name] of [["socle", "socle"], ["calendar", "availability"]] as const) {
    const outcome = params.get(`${name}_connect`);
    if (outcome !== "connected" && outcome !== "refused" && outcome !== "failed") continue;
    const reason = params.get(`${name}_reason`);
    return { from, outcome, reason: reason && /^[a-z_]{1,40}$/.test(reason) ? reason : null };
  }
  return null;
}

const STATE_LABEL: Record<CalendarState, string> = {
  none: "Not connected",
  waiting: "Waiting for the Google sign-in",
  connected: "Connected",
  disconnected: "Disconnected: connect it again",
  unknown: "Can't tell",
};

const RETURN_FAILURES: Record<string, string> = {
  wrong_mailbox: "Another Google account signed in than the one you named. Nothing was connected.",
  scope_not_allowed: "Google granted more than calendar read access, so Socle refused it. Nothing was connected.",
  no_calendar_scope: "Calendar access wasn't granted. Nothing was connected.",
  wrong_provider: "That wasn't a Google account. Nothing was connected.",
  superseded: "A newer sign-in link replaced that one. Start again.",
  source_gone: "That calendar was removed while you signed in. Start again.",
};

const REASONS: Record<string, string> = {
  busy: "Busy",
  time_off: "Time off",
  at_capacity: "Busy",
  outside_working_pattern: "Outside working hours",
  inside_minimum_notice: "Too soon",
  unknown_calendar_disconnected: "A calendar isn't connected",
  unknown_stale_data: "A calendar hasn't been read recently",
};
const reasonLabel = (reason: string) => REASONS[reason] ?? "Not available";

const CALENDARS_LEFT =
  "Socle is disconnected, but EisenQ couldn't disconnect your calendars first: Socle no longer accepts its token. If a calendar was connected, Socle may still be reading it. To stop that today, remove the access in your Google Account (Security → Your connections to third-party apps & services). Then connect Socle again and disconnect it here, or, if that doesn't work, delete it in Socle by its runbook.";

const NOT_REVOKED = "Socle is disconnected. Socle's sign-in didn't confirm that the token was revoked.";

const SOCLE_FAILURES: Record<string, string> = {
  not_set_up: "Socle's sign-in isn't set up in EisenQ yet. Nothing was connected.",
  not_listed: "Socle doesn't list EisenQ for Availability yet. Nothing was connected.",
  unreachable: "Socle's sign-in couldn't be reached. Try again in a minute.",
};

function returnMessage(returned: AvailabilityReturn): { text: string; good: boolean } {
  if (returned.from === "socle") {
    if (returned.outcome === "connected") return { text: "Socle connected.", good: true };
    if (returned.outcome === "refused")
      return { text: "The sign-in to Socle was cancelled. Nothing was connected.", good: false };
    return { text: SOCLE_FAILURES[returned.reason ?? ""] ?? "The sign-in to Socle didn't finish. Start again.", good: false };
  }
  if (returned.outcome === "connected")
    return { text: "Calendar connected. Socle reads it in the next few minutes.", good: true };
  if (returned.outcome === "refused")
    return { text: "The Google sign-in was cancelled. Nothing was connected.", good: false };
  return {
    text: RETURN_FAILURES[returned.reason ?? ""] ?? "The calendar couldn't be connected. Start again.",
    good: false,
  };
}

async function errorOf(res: Response, fallback: string): Promise<string> {
  const body = (await res.json().catch(() => null)) as { error?: unknown } | null;
  return typeof body?.error === "string" ? body.error : fallback;
}

const time = (iso: string) => format(new Date(iso), "HH:mm");
const day = (iso: string) => format(new Date(iso), "EEE d MMM");
const dayTime = (iso: string) => format(new Date(iso), "EEE d MMM, HH:mm");
/** "Mon 2 Jun, 09:00 to 12:00", or both days when it runs past midnight. */
const stretch = (start: string, end: string) =>
  day(start) === day(end) ? `${day(start)}, ${time(start)} to ${time(end)}` : `${dayTime(start)} to ${dayTime(end)}`;

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="pt-5 mt-5" style={{ borderTop: "1px solid var(--line2)" }}>
      <div className="text-[13px] font-semibold mb-2" style={{ color: "var(--ink2)" }}>{title}</div>
      {children}
    </div>
  );
}

const NOTE = "text-[12px] leading-[18px]";
const PRIMARY = "cta text-[13px] font-semibold rounded-[10px] disabled:opacity-40";
const PRIMARY_STYLE = { padding: "9px 18px", color: "var(--btn-fg)", background: "var(--btn-primary)" } as const;
const QUIET = "text-[12.5px] font-semibold rounded-[9px] disabled:opacity-40";
const QUIET_STYLE = { padding: "7px 12px", background: "var(--chip)", color: "var(--ink2)" } as const;

export function SocleAvailabilityPanel({ returned, onConnectionChange }: {
  /** Set when the page was opened by a sign-in sending the person back: Socle's own, or Google's. */
  returned: AvailabilityReturn | null;
  onConnectionChange: (connected: boolean) => void;
}) {
  const confirm = useConfirm();
  const [status, setStatus] = useState<Status | null>(null);
  const [loadError, setLoadError] = useState("");
  const [busy, setBusy] = useState(false);
  // The calendar being connected, and the Google address typed for it.
  const [connecting, setConnecting] = useState<CalendarSlot | null>(null);
  const [address, setAddress] = useState("");
  const [formError, setFormError] = useState("");
  const [answer, setAnswer] = useState<FreeAnswer | null>(null);
  const [askError, setAskError] = useState("");
  const [connectError, setConnectError] = useState("");
  // Stays on the screen: what Disconnect Socle couldn't do.
  const [notice, setNotice] = useState("");

  const load = useCallback(async () => {
    setLoadError("");
    try {
      const res = await fetch("/api/socle/availability");
      if (!res.ok) {
        setLoadError(await errorOf(res, "Couldn't load Availability."));
        return;
      }
      const next = (await res.json()) as Status;
      setStatus(next);
      onConnectionChange(next.connected);
    } catch {
      setLoadError("Couldn't load Availability.");
    }
  }, [onConnectionChange]);

  // Once, when the tab opens.
  useEffect(() => { void load(); }, [load]);

  const connectSocle = async () => {
    setBusy(true);
    setConnectError("");
    try {
      const res = await fetch("/api/socle/connect", { method: "POST" });
      if (!res.ok) {
        setConnectError(await errorOf(res, "Couldn't start the sign-in to Socle."));
        return;
      }
      const { url } = (await res.json()) as { url?: unknown };
      if (typeof url !== "string" || !url.startsWith("https://")) {
        setConnectError("Couldn't start the sign-in to Socle.");
        return;
      }
      // The whole page goes to Socle's own sign-in, and comes back here.
      window.location.assign(url);
    } catch {
      setConnectError("Couldn't start the sign-in to Socle.");
    } finally {
      setBusy(false);
    }
  };

  const startConnect = async (slot: CalendarSlot) => {
    setBusy(true);
    setFormError("");
    try {
      const res = await fetch(`/api/socle/availability/calendars/${slot}/connect`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ expectedEmail: address.trim() }),
      });
      if (!res.ok) {
        setFormError(await errorOf(res, "Couldn't start connecting the calendar."));
        return;
      }
      const { url } = (await res.json()) as { url?: unknown };
      if (typeof url !== "string" || !url.startsWith("https://")) {
        setFormError("Couldn't start connecting the calendar.");
        return;
      }
      // The whole page goes to Google's sign-in, and Socle sends it back.
      window.location.assign(url);
    } catch {
      setFormError("Couldn't start connecting the calendar.");
    } finally {
      setBusy(false);
    }
  };

  const disconnectCalendar = async (slot: CalendarSlot) => {
    const sure = await confirm({
      title: `Disconnect Calendar ${slot}?`,
      message: "Socle deletes its busy time now and stops reading it. You can connect it again later.",
      confirmLabel: "Disconnect",
      destructive: true,
    });
    if (!sure) return;
    setBusy(true);
    try {
      const res = await fetch(`/api/socle/availability/calendars/${slot}`, { method: "DELETE" });
      if (!res.ok) {
        toast.error(await errorOf(res, "Couldn't disconnect the calendar."));
        return;
      }
      toast.success(`Calendar ${slot} disconnected`);
      setAnswer(null);
      await load();
    } catch {
      toast.error("Couldn't disconnect the calendar.");
    } finally {
      setBusy(false);
    }
  };

  const disconnectSocle = async () => {
    const sure = await confirm({
      title: "Disconnect Socle?",
      message: "EisenQ disconnects both calendars in Socle, so Socle stops reading them, then ends its connection to Socle and deletes its tokens. You can connect again later.",
      confirmLabel: "Disconnect Socle",
      destructive: true,
    });
    if (!sure) return;
    setBusy(true);
    setNotice("");
    try {
      const res = await fetch("/api/socle/connection", { method: "DELETE" });
      if (!res.ok) {
        toast.error(await errorOf(res, "Couldn't disconnect Socle."));
        return;
      }
      const { calendarsDisconnected, revoked } = (await res.json().catch(() => ({}))) as {
        calendarsDisconnected?: unknown;
        revoked?: unknown;
      };
      if (calendarsDisconnected === false) setNotice(CALENDARS_LEFT);
      else if (revoked === true) toast.success("Socle disconnected, and its token revoked");
      else setNotice(NOT_REVOKED);
      setAnswer(null);
      setConnecting(null);
      await load();
    } catch {
      toast.error("Couldn't disconnect Socle.");
    } finally {
      setBusy(false);
    }
  };

  // Only this button's press: never when the screen opens, never with "Ask Socle".
  const addMe = async () => {
    setBusy(true);
    try {
      const res = await fetch("/api/socle/availability", { method: "POST" });
      if (!res.ok) {
        toast.error(await errorOf(res, "Couldn't add you to Availability."));
        return;
      }
      const { added } = (await res.json().catch(() => ({}))) as { added?: unknown };
      toast.success(added === false ? "Socle already had you: nothing was changed" : "You're in Socle's Availability");
      setAskError("");
      await load();
    } catch {
      toast.error("Couldn't add you to Availability.");
    } finally {
      setBusy(false);
    }
  };

  const removeAvailability = async () => {
    const sure = await confirm({
      title: "Remove your availability from Socle?",
      message: "Socle deletes you from Availability now: your working hours, your calendars' busy time and its access to them. Your contact isn't touched. This can't be undone.",
      confirmLabel: "Remove my availability",
      destructive: true,
    });
    if (!sure) return;
    setBusy(true);
    try {
      const res = await fetch("/api/socle/availability", { method: "DELETE" });
      if (!res.ok) {
        toast.error(await errorOf(res, "Couldn't remove your availability."));
        return;
      }
      toast.success("Your availability was removed from Socle");
      setAnswer(null);
      setConnecting(null);
      await load();
    } catch {
      toast.error("Couldn't remove your availability.");
    } finally {
      setBusy(false);
    }
  };

  const ask = async () => {
    setBusy(true);
    setAskError("");
    try {
      const res = await fetch("/api/socle/availability/free", { method: "POST" });
      if (!res.ok) {
        setAnswer(null);
        setAskError(await errorOf(res, "Couldn't ask Socle."));
        return;
      }
      setAnswer((await res.json()) as FreeAnswer);
    } catch {
      setAnswer(null);
      setAskError("Couldn't ask Socle.");
    } finally {
      setBusy(false);
    }
  };

  const came = returned ? returnMessage(returned) : null;

  return (
    <div>
      <div className="text-[13px] font-semibold mb-1.5" style={{ color: "var(--ink2)" }}>
        Availability <span className="font-normal" style={{ color: "var(--muted)" }}>· beta</span>
      </div>
      <p className={NOTE} style={{ color: "var(--muted)" }}>
        EisenQ asks Socle when you&apos;re free. Socle reads the busy time of your Google calendars and holds it. EisenQ keeps none of it.
      </p>

      {came && (
        <p role="status" className="text-[12.5px] rounded-[10px] mt-3" style={{ padding: "9px 12px", background: "var(--tint)", color: came.good ? "var(--ink2)" : "var(--tag-fg)" }}>
          {came.text}
        </p>
      )}
      {notice && (
        <p role="alert" className="text-[12.5px] rounded-[10px] mt-3" style={{ padding: "9px 12px", background: "var(--tint)", color: "var(--tag-fg)" }}>
          {notice}
        </p>
      )}
      {loadError && <p role="alert" className="text-[12.5px] mt-3" style={{ color: "var(--tag-fg)" }}>{loadError}</p>}
      {!status && !loadError && <p className={`${NOTE} mt-3`} style={{ color: "var(--muted)" }}>Loading…</p>}

      {status && (
        <Section title="Socle">
          {status.connected ? (
            <div className="flex items-center justify-between gap-3">
              <span className="inline-flex items-center gap-1.5 text-[13px]" style={{ color: "var(--ink3)" }}>
                <span className="w-[6px] h-[6px] rounded-full" style={{ background: "var(--accent)" }} />
                Connected
              </span>
              <button type="button" onClick={() => void disconnectSocle()} disabled={busy} className={QUIET} style={{ ...QUIET_STYLE, color: "var(--tag-fg)" }}>
                Disconnect Socle
              </button>
            </div>
          ) : (
            <div>
              <button
                type="button"
                disabled={!status.signInReady || busy}
                // A full-page redirect to Socle's own sign-in, and back.
                onClick={() => void connectSocle()}
                className={PRIMARY}
                style={PRIMARY_STYLE}
              >
                Connect Socle
              </button>
              <p className={`${NOTE} mt-2`} style={{ color: "var(--muted)" }}>
                {status.signInReady
                  ? "You'll sign in to Socle on its own page, then come back here. Your EisenQ login doesn't change. Calendars you connected before stay in Socle until you disconnect them here or remove the access in your Google Account."
                  : "Not available yet: Socle's sign-in isn't set up in EisenQ. Your EisenQ login doesn't change."}
              </p>
              {connectError && <p role="alert" className="text-[12.5px] mt-2" style={{ color: "var(--tag-fg)" }}>{connectError}</p>}
            </div>
          )}
          {status.connected && status.error && (
            <p role="alert" className="text-[12.5px] mt-2" style={{ color: "var(--tag-fg)" }}>{status.error}</p>
          )}
        </Section>
      )}

      {status?.connected && status.registered === false && (
        <Section title="Add me to Availability">
          <p className={NOTE} style={{ color: "var(--muted)" }}>
            Socle&apos;s Availability doesn&apos;t have you yet. This adds you with your time zone only: no calendar and no working hours. It never changes a person Socle already has. Connecting a calendar adds you too.
          </p>
          <button type="button" onClick={() => void addMe()} disabled={busy} className={`${QUIET} mt-3`} style={QUIET_STYLE}>
            Add me to Availability
          </button>
        </Section>
      )}

      {status?.connected && status.calendars && (
        <Section title="Google calendars">
          <div className="flex flex-col gap-2">
            {status.calendars.map((calendar) => (
              <div key={calendar.slot} className="rounded-[11px]" style={{ padding: "11px 14px", background: "var(--field)", border: "1px solid var(--field-bd)" }}>
                <div className="flex items-center gap-3">
                  <div className="flex-1 min-w-0">
                    <div className="text-[13.5px]" style={{ color: "var(--ink)" }}>Calendar {calendar.slot}</div>
                    <div className="text-[12px] mt-0.5" style={{ color: calendar.state === "disconnected" ? "var(--tag-fg)" : "var(--muted)" }}>
                      {STATE_LABEL[calendar.state]}
                      {calendar.state === "connected" && (calendar.lastReadAt ? ` · last read ${dayTime(calendar.lastReadAt)}` : " · not read yet")}
                    </div>
                  </div>
                  {calendar.state !== "connected" && connecting !== calendar.slot && (
                    <button type="button" disabled={busy} onClick={() => { setConnecting(calendar.slot); setAddress(""); setFormError(""); }} className={QUIET} style={QUIET_STYLE}>
                      Connect calendar
                    </button>
                  )}
                  {calendar.state !== "none" && (
                    <button type="button" disabled={busy} onClick={() => void disconnectCalendar(calendar.slot)} className={QUIET} style={{ ...QUIET_STYLE, color: "var(--tag-fg)" }}>
                      Disconnect
                    </button>
                  )}
                </div>
                {connecting === calendar.slot && (
                  <form className="mt-3" onSubmit={(e) => { e.preventDefault(); void startConnect(calendar.slot); }}>
                    <label htmlFor={`socle-calendar-${calendar.slot}`} className="block text-[12px] mb-1.5" style={{ color: "var(--ink3)" }}>
                      Which Google account? Socle refuses any other. EisenQ doesn&apos;t keep the address.
                    </label>
                    <div className="flex flex-wrap gap-2">
                      <input
                        id={`socle-calendar-${calendar.slot}`}
                        type="email"
                        autoComplete="off"
                        value={address}
                        onChange={(e) => { setAddress(e.target.value); setFormError(""); }}
                        placeholder="you@gmail.com"
                        className="flex-1 min-w-[180px] text-[13.5px] rounded-[10px] outline-none"
                        style={{ padding: "9px 12px", background: "var(--drawer)", border: `1px solid ${formError ? "var(--tag-fg)" : "var(--field-bd)"}`, color: "var(--ink)" }}
                      />
                      <button type="submit" disabled={busy || !address.trim()} className={PRIMARY} style={PRIMARY_STYLE}>
                        Continue to Google
                      </button>
                      <button type="button" disabled={busy} onClick={() => setConnecting(null)} className={QUIET} style={QUIET_STYLE}>
                        Cancel
                      </button>
                    </div>
                    {formError && <p role="alert" className="text-[12px] mt-1.5" style={{ color: "var(--tag-fg)" }}>{formError}</p>}
                    <p className={`${NOTE} mt-2`} style={{ color: "var(--muted)" }}>
                      Socle&apos;s calendar provider may show its own notice first. Google&apos;s page then says the app can &quot;see and download&quot; your calendars: that&apos;s Google&apos;s wording for read access. Socle reads busy time only, never a title, a place or a guest.
                    </p>
                    <p className={`${NOTE} mt-1.5`} style={{ color: "var(--ink3)" }}>
                      If the page asks for anything more than your calendars and your sign-in identity (mail, contacts, files), press Cancel.
                    </p>
                  </form>
                )}
              </div>
            ))}
          </div>
          <p className={`${NOTE} mt-3`} style={{ color: "var(--muted)" }}>
            Only each account&apos;s main calendar counts, from a day back to 14 days ahead. Private events count as busy, events marked free don&apos;t, and an invitation you haven&apos;t answered counts as busy. An answer can be an hour behind. So &quot;free&quot; can be wrong.
          </p>
          <p className={`${NOTE} mt-2`} style={{ color: "var(--muted)" }}>
            To disconnect fully: disconnect the calendar here, then remove the access at Google too (Google Account → Security → Your connections to third-party apps &amp; services). It&apos;s listed under the name Google&apos;s sign-in page showed.
          </p>
        </Section>
      )}

      {status?.connected && status.calendars && (
        <Section title="When am I free?">
          <button type="button" onClick={() => void ask()} disabled={busy} className={PRIMARY} style={PRIMARY_STYLE}>
            {answer ? "Ask again" : "Ask Socle"}
          </button>
          {askError && <p role="alert" className="text-[12.5px] mt-2" style={{ color: "var(--tag-fg)" }}>{askError}</p>}
          {answer && (
            <div className="mt-3 text-[12.5px]" style={{ color: "var(--ink3)" }}>
              <div style={{ color: "var(--muted)" }}>
                {dayTime(answer.from)} to {dayTime(answer.to)}
                {answer.lastReadAt ? ` · calendars last read ${dayTime(answer.lastReadAt)}` : ""}
              </div>
              {answer.status === "unknown" && (
                <p role="status" className="mt-2 font-semibold" style={{ color: "var(--tag-fg)" }}>
                  Can&apos;t tell: {[...new Set(answer.reasons.map(reasonLabel))].join(", ") || "Socle couldn't say"}. Nothing is shown as free.
                </p>
              )}
              {answer.status === "busy" && <p role="status" className="mt-2 font-semibold">No free stretch of 15 minutes or more.</p>}
              {answer.status === "free" && (
                <>
                  <div className="mt-2 font-semibold" style={{ color: "var(--ink2)" }}>Free</div>
                  <ul className="mt-1 flex flex-col gap-0.5">
                    {answer.free.map((f) => <li key={f.start} className="tabular-nums">{stretch(f.start, f.end)}</li>)}
                  </ul>
                </>
              )}
              {answer.conflicts.length > 0 && (
                <>
                  <div className="mt-3 font-semibold" style={{ color: "var(--ink2)" }}>Not free</div>
                  <ul className="mt-1 flex flex-col gap-0.5">
                    {answer.conflicts.map((c) => (
                      <li key={`${c.start}-${c.reason}-${c.calendar ?? 0}`} className="tabular-nums">
                        {stretch(c.start, c.end)} · {reasonLabel(c.reason)}{c.calendar ? ` · Calendar ${c.calendar}` : ""}
                      </li>
                    ))}
                  </ul>
                </>
              )}
            </div>
          )}
        </Section>
      )}

      {status?.connected && status.calendars && (
        <Section title="Remove my availability from Socle">
          <p className={NOTE} style={{ color: "var(--muted)" }}>
            Socle deletes you from Availability: your working hours, your calendars&apos; busy time and its access to them. Your contact isn&apos;t touched. Before you delete your EisenQ account, press this, then Disconnect Socle. Press it the same day, too, if you ever delete your own contact in Socle.
          </p>
          <button type="button" onClick={() => void removeAvailability()} disabled={busy} className={`${QUIET} mt-3`} style={{ ...QUIET_STYLE, color: "var(--tag-fg)" }}>
            Remove my availability
          </button>
        </Section>
      )}
    </div>
  );
}
