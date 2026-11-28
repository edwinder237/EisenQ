import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";
import { NotificationsSettings } from "~/components/NotificationsSettings";
import { Footer } from "~/components/landing/Footer";
import type { NotificationsApi } from "~/lib/notifications/client";
import { DEFAULT_NOTIFICATION_PREFERENCES } from "~/lib/notifications/types";
import type * as DataRetention from "~/lib/data-retention";
import { tombstoneDays, type RetentionFacts } from "~/lib/data-retention";
import { privacyContactFrom } from "~/lib/privacy-notice";
import PrivacyPage from "./page";

// Ops's facts for the deletion section, set per test.
const UNSET: RetentionFacts = { backupRegion: null, backupDays: null, selfDeletion: null };
const facts = vi.hoisted(() => ({ current: null as unknown as RetentionFacts }));
vi.mock("~/lib/data-retention", async (importOriginal) => {
  const actual = await importOriginal<typeof DataRetention>();
  return {
    ...actual,
    get RETENTION_FACTS() {
      return facts.current;
    },
  };
});

// /privacy: legal's notice for notifications, in English and French. It's
// published only with a contact address (NEXT_PUBLIC_PRIVACY_CONTACT):
// without one it answers 404 and nothing links to it (legal, Law 25 s. 3.1,
// on edwinder237/socle#65). The person in charge's name is optional.

const render = () => renderToStaticMarkup(createElement(PrivacyPage));
const footer = () => renderToStaticMarkup(createElement(Footer));
const settings = () =>
  renderToStaticMarkup(
    createElement(NotificationsSettings, {
      api: {} as NotificationsApi,
      draft: DEFAULT_NOTIFICATION_PREFERENCES,
      onChange: () => undefined,
    }),
  );

/** What Next's notFound() throws: its 404. */
function answers404(): boolean {
  try {
    render();
    return false;
  } catch (err) {
    return String((err as { digest?: unknown }).digest).startsWith("NEXT_HTTP_ERROR_FALLBACK;404");
  }
}

function setEnv(contact: string, officer = "") {
  vi.stubEnv("NEXT_PUBLIC_PRIVACY_CONTACT", contact);
  vi.stubEnv("NEXT_PUBLIC_PRIVACY_OFFICER", officer);
}

afterEach(() => {
  vi.unstubAllEnvs();
  facts.current = UNSET;
});
facts.current = UNSET;

describe("/privacy without a contact address", () => {
  it("answers 404, unset or not a plain address", () => {
    setEnv("");
    expect(answers404()).toBe(true);
    setEnv("not an address", "A. Person");
    expect(answers404()).toBe(true);
  });

  it("isn't linked from the landing footer or Settings, and the line under the switches is gone", () => {
    setEnv("");
    expect(footer()).not.toContain("/privacy");
    expect(footer()).toContain("Lumeve");
    const html = settings();
    expect(html).not.toContain("/privacy");
    expect(html).not.toContain("are optional");
    expect(html).toContain("Bell notices");
  });
});

describe("/privacy with a contact address", () => {
  it("renders legal's text in both languages, with the address as a link and the title when no name is set", () => {
    setEnv("privacy@example.com");
    const html = render();
    expect(html).toContain("Privacy notice");
    expect(html).toContain("Avis de confidentialité");
    expect(html).toContain('id="en"');
    expect(html).toContain('id="fr"');
    expect(html).toContain(
      'The person in charge of protecting personal information is EisenQ&#x27;s developer. You can reach them at <a href="mailto:privacy@example.com"',
    );
    expect(html).toContain(
      'est le développeur d&#x27;EisenQ. Vous pouvez la joindre à l&#x27;adresse <a href="mailto:privacy@example.com"',
    );
    expect(html).not.toContain("{{");
    expect(html).not.toContain("account settings");
    // Legal's text, both languages: the providers, the sender, the footer image.
    for (const words of [
      "To show notices, EisenQ uses Novu, a service provider.",
      "and the email to Resend, which sends it.",
      "notifications@notify.socle-services.app",
      "Powered by Novu",
      "When you delete your account, your Novu profile, notices and choices, and Socle&#x27;s record of your choices, are deleted within 30 days.",
      "La cloche ne transmet pas votre adresse courriel à Novu.",
    ])
      expect(html).toContain(words);
  });

  it("names the person in charge when that's set too", () => {
    setEnv("privacy@example.com", "A. Person");
    expect(render()).toContain("is A. Person. You can reach them at");
  });

  it("is linked from the landing footer, and from Settings by the line under the switches", () => {
    setEnv("privacy@example.com");
    expect(footer()).toContain('href="/privacy"');
    const html = settings();
    expect(html).toContain("The daily email and bell notices are optional");
    expect(html).toContain('href="/privacy"');
  });

  it("is public", () => {
    const middleware = readFileSync(fileURLToPath(new URL("../../middleware.ts", import.meta.url)), "utf8");
    expect(middleware).toContain('"/privacy",');
  });
});

describe("the variables", () => {
  it("count anything but a plain address as unset, and refuse a name with markup", () => {
    expect(privacyContactFrom({ NEXT_PUBLIC_PRIVACY_CONTACT: "not an address" }).email).toBeNull();
    expect(privacyContactFrom({ NEXT_PUBLIC_PRIVACY_CONTACT: "a@b.co<script>" }).email).toBeNull();
    expect(privacyContactFrom({ NEXT_PUBLIC_PRIVACY_CONTACT: " a@b.co " }).email).toBe("a@b.co");
    expect(privacyContactFrom({ NEXT_PUBLIC_PRIVACY_OFFICER: "{{x}}" }).officer).toBeNull();
  });
});

describe("Deleting your account (legal's rule, edwinder237/socle#105)", () => {
  const REGION = { en: "US East (N. Virginia)", fr: "Est des États-Unis (Virginie du Nord)" };

  it("is left out until ops has recorded its three facts", () => {
    setEnv("privacy@example.com");
    for (const partial of [UNSET, { ...UNSET, backupRegion: REGION, backupDays: 8 }, { ...UNSET, backupDays: 8, selfDeletion: true }]) {
      facts.current = partial;
      const html = render();
      expect(html).not.toContain("Deleting your account");
      expect(html).not.toContain("Supprimer votre compte");
      expect(html).not.toContain("{{");
      // The person in charge is still there.
      expect(html).toContain("The person in charge of protecting personal information is");
    }
  });

  it("with them, publishes legal's text in both languages, before the person in charge", () => {
    setEnv("privacy@example.com");
    facts.current = { backupRegion: REGION, backupDays: 8, selfDeletion: true };
    const html = render();
    for (const words of [
      "Deleting your account",
      "You can delete your EisenQ account in your account settings, or by writing to the person in charge below. When your account is deleted, we erase all of your EisenQ data:",
      "your tasks and subtasks, with their notes and checklists and anything captured from a web page or an email;",
      "This happens right away, and within 30 days at the latest.",
      "Copies in our database backups (MongoDB Atlas, US East (N. Virginia)), until each backup expires, at most 8 days later.",
      "holding only a coded form of its ID and the date, for 30 days, so that nothing is recreated or sent by mistake.",
      "Clerk, which runs EisenQ&#x27;s sign-in, deletes your account there at the same time.",
      "Supprimer votre compte",
      "Vous pouvez supprimer votre compte EisenQ dans les paramètres de votre compte, ou en écrivant à la personne responsable indiquée ci-dessous.",
      "(MongoDB Atlas, Est des États-Unis (Virginie du Nord)), jusqu&#x27;à l&#x27;expiration de chaque sauvegarde, au plus 8 jours plus tard.",
      "pendant 30 jours, pour que rien ne soit recréé ni envoyé par erreur.",
    ])
      expect(html).toContain(words);
    expect(html).not.toContain("{{");
    // "below": the person in charge comes after the section, in each language.
    expect(html.indexOf("Deleting your account")).toBeLessThan(html.indexOf("The person in charge of protecting"));
    expect(html.indexOf("Supprimer votre compte")).toBeLessThan(html.indexOf("La personne responsable de la protection"));
    expect(html.indexOf("Powered by Novu")).toBeLessThan(html.indexOf("Deleting your account"));
  });

  it("without self-deletion, names writing only; with backups kept past 30 days, keeps the record as long as them", () => {
    setEnv("privacy@example.com");
    facts.current = { backupRegion: REGION, backupDays: 90, selfDeletion: false };
    const html = render();
    expect(html).toContain("You can delete your EisenQ account by writing to the person in charge below.");
    expect(html).toContain("Vous pouvez supprimer votre compte EisenQ en écrivant à la personne responsable indiquée ci-dessous.");
    expect(html).not.toContain("account settings");
    expect(html).not.toContain("paramètres de votre compte");
    expect(html).toContain("at most 90 days later");
    expect(html).toContain("the date, for as long as the backups, so that");
    expect(html).toContain("la date, pendant la durée des sauvegardes, pour que");
  });

  it("keeps a tombstone 30 days, or as long as the backups if that's longer", () => {
    expect(tombstoneDays(UNSET)).toBe(30);
    expect(tombstoneDays({ ...UNSET, backupDays: 8 })).toBe(30);
    expect(tombstoneDays({ ...UNSET, backupDays: 90 })).toBe(90);
  });
});
