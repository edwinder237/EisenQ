import { beforeEach, describe, expect, it, vi } from "vitest";
import { safeFetch } from "~/server/safe-fetch";

// safeFetch follows redirects itself, checking every hop. A credential the
// caller set for one origin (CashFold's X-API-Key, Myndlist's Authorization)
// never follows a redirect to another origin. Literal public addresses, so
// nothing is looked up in DNS.

const START = "https://93.184.216.34/api/day";
const SAME = "https://93.184.216.34/api/v2/day";
const ELSEWHERE = "https://198.51.100.7/collect";

let hops: { url: string; method: string; headers: Headers; body: unknown }[];

function serve(...answers: Response[]) {
  hops = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: URL | string, init?: RequestInit) => {
      hops.push({
        url: String(url),
        method: (init?.method ?? "GET").toUpperCase(),
        headers: new Headers(init?.headers),
        body: init?.body,
      });
      return answers.shift() ?? new Response("ok", { status: 200 });
    }),
  );
}

const redirect = (status: number, location: string) => new Response(null, { status, headers: { location } });

const credentials = {
  "X-API-Key": "cf_FAKEkey000000",
  Authorization: "Bearer mynd_FAKEkey000000",
  "User-Agent": "EisenQ Calendar/1.0",
};

beforeEach(() => {
  hops = [];
});

describe("safeFetch: credentials and redirects", () => {
  it("drops the credentials on a redirect to another origin, and keeps the rest", async () => {
    serve(redirect(302, ELSEWHERE));
    const res = await safeFetch(START, { headers: credentials });
    expect(res.status).toBe(200);
    expect(hops.map((h) => h.url)).toEqual([START, ELSEWHERE]);
    expect(hops[0]!.headers.get("x-api-key")).toBe("cf_FAKEkey000000");
    expect(hops[1]!.headers.get("x-api-key")).toBeNull();
    expect(hops[1]!.headers.get("authorization")).toBeNull();
    expect(hops[1]!.headers.get("user-agent")).toBe("EisenQ Calendar/1.0");
  });

  it("doesn't give them back when a later redirect returns to the first origin", async () => {
    serve(redirect(302, ELSEWHERE), redirect(302, SAME));
    await safeFetch(START, { headers: credentials });
    expect(hops[2]!.headers.get("x-api-key")).toBeNull();
  });

  it("keeps them on a redirect within the same origin, or from http to https on the same host", async () => {
    serve(redirect(301, SAME));
    await safeFetch(START, { headers: credentials });
    expect(hops[1]!.headers.get("x-api-key")).toBe("cf_FAKEkey000000");

    serve(redirect(301, START));
    await safeFetch("http://93.184.216.34/api/day", { headers: credentials });
    expect(hops[1]!.headers.get("authorization")).toBe("Bearer mynd_FAKEkey000000");
  });

  it("never sends a request body to another origin", async () => {
    serve(redirect(307, ELSEWHERE));
    await expect(
      safeFetch(START, { method: "POST", headers: credentials, body: JSON.stringify({ title: "Steps" }) }),
    ).rejects.toThrow(/another origin/);
    expect(hops).toHaveLength(1);
  });

  it("turns a 303 into a GET without the body, as fetch does", async () => {
    serve(redirect(303, SAME));
    await safeFetch(START, { method: "POST", headers: { ...credentials, "Content-Type": "application/json" }, body: "{}" });
    expect(hops[1]).toMatchObject({ method: "GET", body: undefined });
    expect(hops[1]!.headers.get("content-type")).toBeNull();
  });

  it("still refuses a redirect into a private network", async () => {
    serve(redirect(302, "http://169.254.169.254/latest/meta-data/"));
    await expect(safeFetch(START)).rejects.toThrow(/not permitted/);
    expect(hops).toHaveLength(1);
  });
});
