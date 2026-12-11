---
name: publish-fallbacks
when: A deploy or drop fails and you are deciding whether to retry, change approach, or stop.
summary: The decision tree for deploy errors — when to switch to the CLI, when to stop, and when to wait.
---

# Rule: publish fallbacks

When a deploy fails, do not guess. Match the error to one of these cases and
follow it exactly. The wrong reaction burns quota or loops forever.

## SCOPE_INVALID

This is a known platform issue, not a mistake in your request. Do not retry with
different flag or path permutations — they will all fail the same way. If a
terminal is available, deploy from the CLI instead (`grid plug <path>` or
`grid plug <url>`). If no terminal is available, stop and tell the user
this is a known issue and needs the CLI.

## 429 rate limit

Too many deploys in a short time. Stop. Do not sign in again to work around it —
that is a login-loop and it does not reset the limit. Do not retry the same
deploy right away. Tell the user the limit is reached and they can try again
later.

## Signed in + server error

When you are signed in and the deploy hits a server error, retry the deploy
once or stop and tell the user. Every deploy needs the signed-in account.

## EDIT_REJECTED

The entity you are re-plugging is archived or expired, so it cannot be edited.
Do not silently create a new entity — that mints a new URL and orphans the one
the user has been sharing. Ask the user first whether to create a fresh entity,
then create one only if they say yes.

Match the error, take the one correct action, and stop. Do not permute.
