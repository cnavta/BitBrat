# BL-039: Real OAuth Sign-in on Staging (Twitch)

Observed 2026-12-15 (REQ-032). Read-only: container logs and `psql` with `default_transaction_read_only=on`. No values of secrets or tokens were read.

## Deployed state

| Container | Started (UTC) | Host port |
|---|---|---|
| admin-ui | 2026-12-14 23:07:15 | 3028 |
| oauth-flow | 2026-12-14 23:07:24 | 3001 |

- admin-ui `admin_ui.config_loaded`: `publicUrl` `http://staging.bitbrat.lan:3028`, `providerSignIn: true`, `loginProviders: ["twitch","discord"]`, `operatorCount: 1`, `devAutoGrant: false`. No `admin_ui.config.oauth_sign_in_incomplete`.
- oauth-flow: 0 `oauth.login.misconfigured` lines since start.

## Sign-in by the human (Twitch), 2026-12-15 UTC

| Time | Service | Log |
|---|---|---|
| 14:16:24.487 | admin-ui | `admin_ui.auth.login_started` provider twitch |
| 14:16:24.502 | oauth-flow | `oauth.login.start` provider twitch, client admin-ui |
| 14:16:38.681 | oauth-flow | code exchange, `redirectUri` `http://localhost:3001/oauth/login/twitch/callback` |
| 14:16:39.212 | oauth-flow | `oauth.login.success` sub `twitch:91960688`, client admin-ui |
| 14:16:39.226 | admin-ui | `admin_ui.auth.login` uid `twitch:91960688`, method `oauth:twitch` |

The human reported the sign-in succeeded. They used the manual host change from `localhost` to `staging.bitbrat.lan` at the provider callback (TA §13 D-23).

After the sign-in, admin-ui answered `/session` 200 (2), `/catalog` 200 (4) and `/inspection` 200 (1). There were no warn or error lines. `/catalog` and `/inspection` need `tool:inspect`, so the session principal holds it. This is shown by the 200s, not by reading the `/api/v1/session` body. `twitch:91960688` is the one entry in `ADMIN_UI_OPERATORS`.

## Shared bot token records unchanged

The oauth-flow login router has no token store (`src/services/oauth/login-routes.ts`). The staging token records, read by id and `updated_at` only:

| id | updated_at (UTC) |
|---|---|
| `twitch:broadcaster` | 2026-12-15 14:12:00 |
| `twitch:bot` | 2026-12-14 19:23:24 |

Neither was written during the sign-in (14:16:24 to 14:16:39). `auth_scopes` has 0 rows. No before snapshot was taken, so this comparison uses the sign-in window.

## Not yet done

- Discord sign-in. Discord is configured (`loginProviders` includes discord).
- AC-13: an account that is not an operator and has no `admin` role sees the no-access page with its platform ID. Needs a second account.
