import { useCallback, useEffect, useRef, useState } from "react";
import { BUSY_FRESH_MS, type BusyAnswer } from "~/lib/planner-busy";

// Socle's busy time, for Task Planning and "Today's schedule". Asked when the
// dashboard opens, when Task Planning opens after the answer is an hour old,
// when the person presses "Ask again", and after they turn a calendar's names
// on or off: no timer asks on its own. The answer lives in this page's memory
// and nowhere else.

export interface SocleBusy {
  answer: BusyAnswer | null;
  /** What to tell the person when Socle couldn't be asked. */
  trouble: string | null;
  loading: boolean;
  askAgain: () => void;
  /** Drops what the page holds, at once, and asks again: a calendar's event names were turned on or off. */
  forget: () => void;
}

const COULD_NOT_ASK = "Couldn't ask Socle. Try again in a minute.";

/**
 * `open`: whether something on the page shows the answer. `wake`: when it
 * changes (Task Planning opening), an answer older than an hour is replaced.
 */
export function useSocleBusy(open: boolean, connected: boolean, wake?: unknown): SocleBusy {
  const [answer, setAnswer] = useState<BusyAnswer | null>(null);
  const [trouble, setTrouble] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  // Bumped by forget(), so the effect below asks again.
  const [dropped, setDropped] = useState(0);
  const askedAt = useRef(0);
  // Only the newest ask may speak: an older one, or one made before a disconnect, is dropped.
  const turn = useRef(0);

  const ask = useCallback(async () => {
    const mine = ++turn.current;
    askedAt.current = Date.now();
    setLoading(true);
    let next: BusyAnswer | null = null;
    let problem: string | null = null;
    try {
      const res = await fetch("/api/socle/availability/busy", { method: "POST" });
      const body = (await res.json().catch(() => null)) as (Partial<BusyAnswer> & { error?: unknown }) | null;
      if (res.ok && body && Array.isArray(body.busy)) next = body as BusyAnswer;
      else problem = typeof body?.error === "string" ? body.error : COULD_NOT_ASK;
    } catch {
      problem = COULD_NOT_ASK;
    }
    if (mine !== turn.current) return;
    // A failed ask leaves nothing behind: an old answer isn't passed off as today's.
    if (!next) askedAt.current = 0;
    setAnswer(next);
    setTrouble(problem);
    setLoading(false);
  }, []);

  useEffect(() => {
    if (!connected) {
      turn.current++;
      askedAt.current = 0;
      setAnswer(null);
      setTrouble(null);
      setLoading(false);
      return;
    }
    if (open && Date.now() - askedAt.current >= BUSY_FRESH_MS) void ask();
  }, [open, connected, ask, wake, dropped]);

  const askAgain = useCallback(() => {
    if (connected) void ask();
  }, [connected, ask]);

  const forget = useCallback(() => {
    turn.current++;
    askedAt.current = 0;
    setAnswer(null);
    setTrouble(null);
    setLoading(false);
    setDropped((n) => n + 1);
  }, []);

  return { answer, trouble, loading, askAgain, forget };
}
