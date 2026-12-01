# ADR-0020: A generated source secret is returned once, on create

- **Status**: Proposed
- **Date**: 2026-12-01
- **Deciders**: Day 3 session; the human lead has not confirmed it yet

## Context

`POST /api/v1/sources` in `standard-webhooks` mode makes `secret` optional: "if omitted, one is
generated". The same contract also said the secret "is never returned by any endpoint; keep the
value you send". Taken together, a generated secret could never be read by anyone, so the provider
could never sign with it and every webhook to that source would fail with `401`.

The Standard Webhooks model is that the **sender** issues the secret and shares it with the
receiver. Some providers do that (the user pastes their secret); others expect the receiver to
supply one (the user wants us to generate it). Both are legitimate, so dropping the "generate" case
would make the form harder to use, and keeping it silent makes it useless.

Destinations already solve the same problem: their signing secret is generated and returned once,
on create and on rotate ([ADR-0008](0008-signatures-and-secrets.md)).

## Decision

- When the server generates a source secret, the `201` response of `POST /api/v1/sources` carries it
  as `secret` (schema `SourceCreated` in [openapi.yaml](../api/openapi.yaml)). That is the only
  response that ever contains it.
- A secret the caller sent is never echoed back, not even on create. The caller already has it.
- Every other endpoint, including `GET` and `PATCH` of the same source, returns `hasSecret` only.
- A `standard-webhooks` secret the caller sends must be a valid `whsec_` secret; otherwise `400`
  with `details[0].path = "secret"`. Before this check, a typo was accepted and turned every
  webhook into a `500`.
- The dashboard shows a returned secret once, with a "copy it now" warning, as it does for a
  destination's signing secret.

## Alternatives considered

| Option | Why not |
|---|---|
| Never generate; require `secret` for `standard-webhooks` | Correct but less helpful: the user has to generate a `whsec_` value elsewhere first |
| Generate, and keep it unreadable (the old text) | The source can never verify a webhook. A trap |
| A "reveal secret" endpoint | The secret would be readable forever by anyone with the API key, and every read is a chance to leak it. Rotation-and-show-once is the usual pattern |
| Always echo the secret on create | Puts a value the caller already has into another response body and log path for no gain |

## Consequences

- The `201` body of a source has an optional field. Clients that ignore it lose nothing.
- A user who closes the dialog without copying the secret has to set a new one with `PATCH`
  (there is no source rotate endpoint; that is not in [PRD.md](../PRD.md)).
- [SECURITY.md](../SECURITY.md#secret-encryption) still holds: the secret is stored only as an
  AES-256-GCM envelope.

## What I should be able to explain

**Q: Why return the secret at all, if secrets are never returned?**
A: A secret only the server knows is useless: the sender has to sign with it. "Shown once" is the
smallest exposure that still works, and it is what we already do for destination signing secrets.

**Q: Why not echo the secret the user sent?**
A: They already have it. Every extra copy in a response is another place it can end up: browser
history, a proxy log, a screenshot.
