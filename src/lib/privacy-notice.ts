// EisenQ's privacy notice (/privacy). Legal's text, word for word, in English
// and French:
// - Notifications: edwinder237/socle, docs/privacy/eisenq-notifications-notice.md,
//   as updated on 2026-11-28.
// - Deleting your account: edwinder237/socle,
//   docs/privacy/eisenq-account-deletion.md, section 6 (#105). It's published
//   only once ops has recorded the three facts it states
//   (~/lib/data-retention.ts): until then /privacy leaves it out.
// - The person in charge, after both.
// Marc publishes it and may change it; anything that stops being true (a new
// field, task names, a new provider, tracking) changes this text first, after
// a new legal review.
//
// Two placeholders, filled from public variables so no one's name or address
// sits in the code:
// - {{PRIVACY_OFFICER}}: NEXT_PUBLIC_PRIVACY_OFFICER, the person in charge of
//   protecting personal information. Optional: unset, the title "EisenQ's
//   developer", which legal accepts (a title is enough).
// - {{PRIVACY_CONTACT}}: NEXT_PUBLIC_PRIVACY_CONTACT, their address. Required:
//   without a plain address the notice has no contact information (Law 25,
//   s. 3.1; PIPEDA 4.8.2, legal on edwinder237/socle#65), so /privacy answers
//   404 and nothing links to it (privacyNoticePublished()).

import { RETENTION_FACTS, tombstoneDays, type RetentionFacts } from "~/lib/data-retention";

export type NoticeLanguage = "en" | "fr";

export type NoticeBlock =
  | { kind: "p"; lead?: string; text: string }
  | { kind: "list"; lead?: string; text?: string; items: string[] };

export interface NoticeSection {
  heading: string;
  blocks: NoticeBlock[];
}

export interface NoticeText extends NoticeSection {
  lang: NoticeLanguage;
}

export const PRIVACY_OFFICER = "{{PRIVACY_OFFICER}}";
export const PRIVACY_CONTACT = "{{PRIVACY_CONTACT}}";

const SENDER = "notifications@notify.socle-services.app";

export const NOTICE: readonly NoticeText[] = [
  {
    lang: "en",
    heading: "Notifications",
    blocks: [
      { kind: "p", text: "EisenQ has a bell inside the app and an optional daily summary email." },
      {
        kind: "p",
        lead: "The bell.",
        text: "The bell is on for every account, and you can turn it off in Settings → Notifications. It shows reminders about your tasks, which come from EisenQ itself and stay in EisenQ, and notices, such as a daily copy of your summary with the same three counts and never a task name, note or date. To show notices, EisenQ uses Novu, a service provider. Novu stores your notices, whether you have read or dismissed each one, and your notification choices. While EisenQ is open with the bell on, your browser contacts Novu when the page loads, when you open the bell and every 5 minutes. So Novu receives your IP address and your browser details, and can tell when EisenQ is open. Novu keeps each notice for 30 days, dismissed or not, and your choices until your account is deleted. The bell doesn't give Novu your email address.",
      },
      {
        kind: "p",
        lead: "The daily summary email.",
        text: `It's off until you turn it on in Settings → Notifications and save. It shows how many of your tasks are overdue or due today, how many are coming up and how many routines you missed. It holds counts only, never task names, notes or dates. You get at most one a day, from ${SENDER}. You can stop it in EisenQ's settings, or with the one-click unsubscribe link in any summary email.`,
      },
      {
        kind: "p",
        lead: "Who handles your information.",
        text: "EisenQ passes your account ID and your summary's three counts to Socle, a notification service run by EisenQ's developer and hosted by Vercel and Neon. If you turned the summary email on, EisenQ also passes your account's primary email address. Socle keeps your choices for the bell and the email (on or off, and when and how each changed), without your email address, until your account is deleted. It hands the notices to Novu, which stores them, and the email to Resend, which sends it. All of them are in the United States, outside Quebec and Canada. Your information there is covered by our agreements with them, but US law applies to it, and US authorities may be able to access it.",
      },
      {
        kind: "list",
        lead: "How long it's kept.",
        items: [
          "Novu keeps your email address only while the summary is on.",
          "Novu and Resend keep each email for about 30 days.",
          "Socle keeps a record that a notice or email was sent, without your address or ID, for about 90 days.",
          "When you delete your account, your Novu profile, notices and choices, and Socle's record of your choices, are deleted within 30 days.",
        ],
      },
      {
        kind: "p",
        lead: "Tracking.",
        text: 'Open and click tracking are off. However, Novu adds a "Powered by Novu" image to each email. If you open the email with images turned on, Novu may learn that the email was opened, when it was opened, and the IP address of the device or mail service that loaded the image. If you click the unsubscribe link, Vercel, which hosts Socle, receives your IP address with that request.',
      },
    ],
  },
  {
    lang: "fr",
    heading: "Notifications",
    blocks: [
      { kind: "p", text: "EisenQ offre une cloche dans l'application et, si vous le souhaitez, un courriel de résumé quotidien." },
      {
        kind: "p",
        lead: "La cloche.",
        text: "La cloche est activée pour chaque compte, et vous pouvez la désactiver dans Paramètres → Notifications. Elle affiche des rappels sur vos tâches, qui viennent d'EisenQ et restent dans EisenQ, et des avis, comme une copie quotidienne de votre résumé avec les trois mêmes chiffres, jamais le nom, les notes ni les dates de vos tâches. Pour afficher les avis, EisenQ fait appel à Novu, un fournisseur de services. Novu conserve vos avis, le fait que vous ayez lu ou écarté chacun d'eux, ainsi que vos choix de notifications. Quand EisenQ est ouvert et que la cloche est activée, votre navigateur communique avec Novu à l'ouverture de la page, quand vous ouvrez la cloche et toutes les 5 minutes. Novu reçoit donc votre adresse IP et des renseignements sur votre navigateur, et peut savoir quand EisenQ est ouvert. Novu conserve chaque avis 30 jours, écarté ou non, et vos choix jusqu'à la suppression de votre compte. La cloche ne transmet pas votre adresse courriel à Novu.",
      },
      {
        kind: "p",
        lead: "Le courriel de résumé quotidien.",
        text: `Il reste désactivé tant que vous ne l'activez pas dans Paramètres → Notifications et que vous n'enregistrez pas ce choix. Il indique combien de vos tâches sont en retard ou à faire aujourd'hui, combien sont à venir et combien de routines vous avez manquées. Il ne contient que des chiffres, jamais le nom, les notes ni les dates de vos tâches. Vous en recevez au plus un par jour, envoyé par ${SENDER}. Vous pouvez l'arrêter dans les paramètres d'EisenQ, ou en un clic avec le lien de désabonnement présent dans chaque courriel de résumé.`,
      },
      {
        kind: "p",
        lead: "Qui traite vos renseignements.",
        text: "EisenQ transmet votre identifiant de compte et les trois chiffres de votre résumé à Socle, un service de notifications exploité par le développeur d'EisenQ et hébergé par Vercel et Neon. Si vous avez activé le courriel de résumé, EisenQ transmet aussi l'adresse courriel principale de votre compte. Socle conserve vos choix pour la cloche et le courriel (activé ou non, ainsi que la date et la façon dont chacun a changé), sans votre adresse courriel, jusqu'à la suppression de votre compte. Il confie les avis à Novu, qui les conserve, et le courriel à Resend, qui l'envoie. Tous se trouvent aux États-Unis, à l'extérieur du Québec et du Canada. Vos renseignements y sont protégés par nos ententes avec ces fournisseurs, mais ils restent soumis aux lois américaines, et les autorités américaines pourraient y avoir accès.",
      },
      {
        kind: "list",
        lead: "Durée de conservation.",
        items: [
          "Novu ne conserve votre adresse courriel que pendant que le résumé est activé.",
          "Novu et Resend conservent chaque courriel environ 30 jours.",
          "Socle garde environ 90 jours une trace de l'envoi d'un avis ou d'un courriel, sans votre adresse ni votre identifiant.",
          "Quand vous supprimez votre compte, votre profil, vos avis et vos choix chez Novu, ainsi que la trace de vos choix chez Socle, sont supprimés dans les 30 jours.",
        ],
      },
      {
        kind: "p",
        lead: "Suivi.",
        text: "Le suivi des ouvertures et des clics est désactivé. Toutefois, Novu ajoute en bas de chaque courriel la mention « Powered by Novu » avec une image. Si vous ouvrez le courriel avec les images activées, Novu peut apprendre que le courriel a été ouvert, à quel moment, et l'adresse IP de l'appareil ou du service de messagerie qui a chargé l'image. Si vous cliquez sur le lien de désabonnement, Vercel, qui héberge Socle, reçoit votre adresse IP avec cette demande.",
      },
    ],
  },
];

/** The person in charge: after every section, so the deletion section's "below" holds. */
export const CONTACT: Record<NoticeLanguage, NoticeBlock> = {
  en: {
    kind: "p",
    text: `The person in charge of protecting personal information is ${PRIVACY_OFFICER}. You can reach them ${PRIVACY_CONTACT} to find out what we hold about you, to correct it, or to have it deleted. We answer within 30 days.`,
  },
  fr: {
    kind: "p",
    text: `La personne responsable de la protection des renseignements personnels est ${PRIVACY_OFFICER}. Vous pouvez la joindre ${PRIVACY_CONTACT} pour savoir quels renseignements nous détenons à votre sujet, pour les faire corriger ou pour les faire supprimer. Nous répondons dans les 30 jours.`,
  },
};

// "Deleting your account" (legal's draft, section 6). The placeholders are
// filled from ops's facts: {{HOW}} the first sentence (with "in your account
// settings" only while Clerk's self-deletion is on), {{REGION}} and {{DAYS}}
// the backups', {{KEPT}} the tombstone's period.
const DELETION: Record<
  NoticeLanguage,
  NoticeSection & { how: { settings: string; writing: string }; kept: { thirty: string; backups: string } }
> = {
  en: {
    heading: "Deleting your account",
    how: {
      settings: "You can delete your EisenQ account in your account settings, or by writing to the person in charge below.",
      writing: "You can delete your EisenQ account by writing to the person in charge below.",
    },
    kept: { thirty: "30 days", backups: "as long as the backups" },
    blocks: [
      {
        kind: "list",
        text: "{{HOW}} When your account is deleted, we erase all of your EisenQ data:",
        items: [
          "your tasks and subtasks, with their notes and checklists and anything captured from a web page or an email;",
          "your goals, routines and maintenance items;",
          "your settings, and the keys, tokens and calendar addresses you connected;",
          "the access of the browser extension and of AI apps;",
          "your notifications.",
        ],
      },
      { kind: "p", text: "This happens right away, and within 30 days at the latest. It can't be undone." },
      {
        kind: "list",
        text: "Some traces stay for a limited time:",
        items: [
          "Copies in our database backups (MongoDB Atlas, {{REGION}}), until each backup expires, at most {{DAYS}} days later. If we ever restore a backup, we erase deleted accounts again before using it.",
          "A record that the account was deleted, holding only a coded form of its ID and the date, for {{KEPT}}, so that nothing is recreated or sent by mistake.",
          "Request logs at Vercel, our host, for about a day.",
          "Notification emails at Novu and Resend, for about 30 days (see Notifications).",
        ],
      },
      { kind: "p", text: "Clerk, which runs EisenQ's sign-in, deletes your account there at the same time." },
      {
        kind: "p",
        text: "What we can't erase for you is what other services keep under your own account with them: Google (Gemini), Anthropic (Claude and your Assistant routine), CashFold, Myndlist, your calendar provider, and the AI apps you connected to EisenQ. Deleting your EisenQ account ends EisenQ's access to them. To remove their copies, or to cancel a key or token, go to each service. Settings EisenQ saved in your browser, and the browser extension, stay on your device until you clear the site's data or remove the extension.",
      },
    ],
  },
  fr: {
    heading: "Supprimer votre compte",
    how: {
      settings: "Vous pouvez supprimer votre compte EisenQ dans les paramètres de votre compte, ou en écrivant à la personne responsable indiquée ci-dessous.",
      writing: "Vous pouvez supprimer votre compte EisenQ en écrivant à la personne responsable indiquée ci-dessous.",
    },
    kept: { thirty: "30 jours", backups: "la durée des sauvegardes" },
    blocks: [
      {
        kind: "list",
        text: "{{HOW}} Quand votre compte est supprimé, nous effaçons toutes vos données EisenQ :",
        items: [
          "vos tâches et sous-tâches, avec leurs notes, leurs listes de contrôle et tout ce qui a été capturé d'une page Web ou d'un courriel;",
          "vos objectifs, vos routines et vos éléments d'entretien;",
          "vos paramètres, ainsi que les clés, jetons et adresses de calendrier que vous avez connectés;",
          "l'accès de l'extension de navigateur et des applications d'IA;",
          "vos notifications.",
        ],
      },
      { kind: "p", text: "Cela se fait immédiatement, et au plus tard dans les 30 jours. C'est irréversible." },
      {
        kind: "list",
        text: "Certaines traces restent pendant une durée limitée :",
        items: [
          "Les copies dans les sauvegardes de notre base de données (MongoDB Atlas, {{REGION}}), jusqu'à l'expiration de chaque sauvegarde, au plus {{DAYS}} jours plus tard. Si nous devions restaurer une sauvegarde, nous effacerions de nouveau les comptes supprimés avant de l'utiliser.",
          "Une trace de la suppression du compte, qui ne contient qu'une forme codée de son identifiant et la date, pendant {{KEPT}}, pour que rien ne soit recréé ni envoyé par erreur.",
          "Les journaux de requêtes de Vercel, notre hébergeur, pendant environ une journée.",
          "Les courriels de notification chez Novu et Resend, pendant environ 30 jours (voir Notifications).",
        ],
      },
      { kind: "p", text: "Clerk, qui gère la connexion à EisenQ, supprime votre compte chez lui en même temps." },
      {
        kind: "p",
        text: "Nous ne pouvons pas effacer pour vous ce que d'autres services conservent dans votre propre compte chez eux : Google (Gemini), Anthropic (Claude et votre routine Assistant), CashFold, Myndlist, votre fournisseur de calendrier et les applications d'IA que vous avez connectées à EisenQ. La suppression de votre compte EisenQ met fin à l'accès d'EisenQ à ces services. Pour supprimer leurs copies, ou pour annuler une clé ou un jeton, adressez-vous à chacun d'eux. Les paramètres qu'EisenQ a enregistrés dans votre navigateur, et l'extension de navigateur, restent sur votre appareil jusqu'à ce que vous effaciez les données du site ou retiriez l'extension.",
      },
    ],
  },
};

/**
 * The "Deleting your account" section in a language, filled from ops's
 * facts, or null while any of them is missing (legal's draft: fill in the
 * region and the backups' days, pick the tombstone's period, and keep "in
 * your account settings" only if Clerk's self-deletion is on).
 */
export function deletionNotice(lang: NoticeLanguage, facts: RetentionFacts = RETENTION_FACTS): NoticeSection | null {
  const { backupRegion, backupDays, selfDeletion } = facts;
  if (backupRegion === null || backupDays === null || selfDeletion === null) return null;
  const text = DELETION[lang];
  const fill = (s: string) =>
    s
      .replace("{{HOW}}", selfDeletion ? text.how.settings : text.how.writing)
      .replace("{{REGION}}", backupRegion[lang])
      .replace("{{DAYS}}", String(backupDays))
      .replace("{{KEPT}}", tombstoneDays(facts) > 30 ? text.kept.backups : text.kept.thirty);
  return {
    heading: text.heading,
    blocks: text.blocks.map((b) =>
      b.kind === "p"
        ? { ...b, text: fill(b.text) }
        : { ...b, ...(b.text ? { text: fill(b.text) } : {}), items: b.items.map(fill) },
    ),
  };
}

const EMAIL = /^[^\s@<>"]{1,64}@[^\s@<>"]{1,190}\.[A-Za-z]{2,24}$/;

export interface PrivacyContact {
  officer: string | null;
  /** A plain email address, or null when unset or not one. */
  email: string | null;
}

/** From the optional public variables. Anything that isn't a plain address counts as unset. */
export function privacyContactFrom(source: {
  NEXT_PUBLIC_PRIVACY_OFFICER?: string;
  NEXT_PUBLIC_PRIVACY_CONTACT?: string;
}): PrivacyContact {
  const officer = source.NEXT_PUBLIC_PRIVACY_OFFICER?.trim();
  const email = source.NEXT_PUBLIC_PRIVACY_CONTACT?.trim();
  return {
    officer: officer && officer.length <= 120 && !/[<>{}]/.test(officer) ? officer : null,
    email: email && EMAIL.test(email) ? email : null,
  };
}

/** Whether /privacy is published: only with a contact address. Nothing links to it otherwise. */
export function privacyNoticePublished(contact: PrivacyContact = privacyContact()): contact is PrivacyContact & { email: string } {
  return contact.email !== null;
}

export function privacyContact(): PrivacyContact {
  // Listed in src/env.js. Read directly: Next inlines NEXT_PUBLIC_ values at
  // build time, and the tests set them per case.
  return privacyContactFrom({
    NEXT_PUBLIC_PRIVACY_OFFICER: process.env.NEXT_PUBLIC_PRIVACY_OFFICER,
    NEXT_PUBLIC_PRIVACY_CONTACT: process.env.NEXT_PUBLIC_PRIVACY_CONTACT,
  });
}

/** The words that fill each placeholder, in a language. The address itself is rendered as a link by the page. */
export function placeholderWords(lang: NoticeLanguage, contact: PrivacyContact) {
  return {
    officer: contact.officer ?? (lang === "fr" ? "le développeur d'EisenQ" : "EisenQ's developer"),
    contactBefore: lang === "fr" ? "à l'adresse " : "at ",
  };
}
