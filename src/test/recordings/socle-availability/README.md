# Recorded answers: Socle's Availability

What `src/server/socle-availability.test.ts` answers the client with. No test reaches Socle.

**None of these was captured from a live call.** EisenQ isn't allowed one yet. Each file is an
answer written down from Socle's own documents, and its `origin` says which:

- **The guide's example:** from edwinder237/socle,
  `docs/guides/domain/availability/README.md`, as read on 2026-12-08 at commit `8a21279`.
- **Built from the contract's schema:** from https://socle-services.app/v1/openapi.json, as
  downloaded on 2026-12-08 (SHA-256 `e854fd78…a5529e`), with made-up values.
- **Socle's guide as changed by edwinder237/socle#324:** event names (`event-titles.*`), from
  that pull request's guide and contract as read on 2026-12-09 at commit `f6b3046`. It was
  merged unchanged the same day. No live answer yet: to check once Socle's side is set up.
- **Made up:** an answer Socle shouldn't give, to prove the client refuses it.

Everything in them is made up: the person's ID is the guide's own example, the request ID too,
and the connect link leads nowhere. No real person, account, calendar or token appears.

Each file: `origin`, `status`, `headers`, and `body` (JSON) or `raw` (the bytes as sent).

Once Socle's owner allows a first try with a made-up person, real answers replace these, with
their IDs swapped for the made-up ones before they're committed.
