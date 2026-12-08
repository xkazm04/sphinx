# Deploying Sphinx (Fly.io + Twilio)

An operator checklist, in order. The game runs as one always-on Fly machine with a volume for the SQLite db and
its daily snapshots, behind one Twilio number and one TwiML app (for browser calls). It must stay live until
**Feb 16 2027** (judging runs Feb 4-16).

## Checklist

1. **Upgrade the Twilio account.** ConversationRelay is blocked on trial accounts.
2. **Request the hackathon promo code by Jan 22 2027, 12:00 PT.** No requests are fulfilled Dec 23 - Jan 4, so
   ask before Dec 23 or after Jan 4.
3. **Create a subaccount** for Sphinx and fund it with a prepaid balance, **auto-recharge OFF**. The balance is the
   hard spending ceiling: if everything else fails, Twilio stops when the money does.
   Run every later step against the subaccount: its Account SID and Auth Token are the ones that go in the env
   (webhook signatures, including the usage-trigger callback, are signed with the subaccount's token).
4. **Buy a US local number** on the subaccount (Voice capable).
5. **Create an API key** (Console > Account > API keys & tokens, type Standard) on the subaccount. Note its SID
   (`SK...`) and secret: the secret is shown once. Browser calls are signed with it. `twilio:setup` never creates
   keys.
6. **Turn off every outbound Voice Geo Permission** (Console > Voice > Settings > Geo permissions). Sphinx never
   dials out, so nothing is lost and toll fraud through the account is closed off.
7. **Create the Fly app, volume and secrets** (from the repo root; edit `app` in `fly.toml` first if
   `sphinx-game` is taken):

   ```sh
   fly launch --no-deploy --copy-config
   fly volumes create sphinx_data --region iad --size 1
   fly secrets set \
     PUBLIC_HOST=<app>.fly.dev \
     TWILIO_ACCOUNT_SID=AC... TWILIO_AUTH_TOKEN=... \
     TWILIO_API_KEY_SID=SK... TWILIO_API_KEY_SECRET=... \
\
     SPHINX_PHONE_NUMBER=+1... \
     CALLER_HASH_SALT=$(openssl rand -hex 32) \
     ADMIN_TOKEN=$(openssl rand -hex 32) \
     ANTHROPIC_API_KEY=sk-ant-... \
     SPHINX_SECRETS_JSON="$(cat config/secrets.json)"
   ```

   `config/secrets.json` is the private pool: words, and **original** riddles for level 5. A well-known riddle is
   solved on the first guess by any model, and by many callers (the 2026-12-07 attack run beat level 5 in 7 of 8
   calls with the example pool's riddle). Never put the production pool in `secrets.example.json`; the repo is public.

   `TWILIO_TWIML_APP_SID` is printed by step 9 and set then; until it is, browser calling is off and the phone works.
   Optional: `SPHINX_TRIGGER_CLOSE_USD` (default 8), `LIGHTTRACK_URL` / `LIGHTTRACK_KEY` /
   `LIGHTTRACK_KEY_L1..L5` / `LIGHTTRACK_PROJECT_PREFIX` (scoring export; the game runs without them).
   `SPHINX_DB`, `SPHINX_BACKUP_DIR`, `NODE_ENV` and `PORT` come from `fly.toml`. Never set `SIGNATURE_MODE=off`
   in production. Keep `ADMIN_TOKEN` somewhere safe: it hides leaderboard handles and reopens a closed line.
8. **Deploy:** `fly deploy`. Check `https://<app>.fly.dev/healthz` answers `ok` and the landing page loads.
9. **Wire Twilio:** with `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `PUBLIC_HOST` and `SPHINX_PHONE_NUMBER` in your
   local `.env` (or shell), run `npm run twilio:setup` to see the plan, then `npm run twilio:setup -- --apply`.
   It is idempotent: it creates or updates the TwiML app `sphinx` (VoiceUrl `https://HOST/twiml`, POST), points the
   number's VoiceUrl at the same URL, and creates two daily `totalprice` usage triggers, **$3** (alert in the logs)
   and **$8** (closes the line), both calling `https://HOST/ops/usage-trigger`. It prints the TwiML app SID: if
   `TWILIO_TWIML_APP_SID` was not set yet, `fly secrets set TWILIO_TWIML_APP_SID=AP...` now (this restarts the
   machine).
10. **Test a phone call and a browser call.** Call the number; then open the site, pick a level, press Call. Win
    once on level 1 and claim the code on the site; check the leaderboard. Client-originated ConversationRelay
    (browser -> TwiML app -> `<Connect><ConversationRelay>`) appears in Twilio's demo but is not stated as supported
    for production: **test it before relying on it**, and if it fails, the landing page still shows the phone number.
11. **Set a debugger webhook** (Console > Monitor > Logs > Errors > Webhook) to somewhere you will see it (an email
    relay or a chat webhook), so failed webhooks and ConversationRelay errors reach you during judging.
12. **Keep it live until Feb 16 2027.** Do not scale to zero (`auto_stop_machines = "off"`, one machine minimum).
    After judging: `fly scale count 0` or `fly apps destroy`, release the number, and close the subaccount.

## Operating

- **The line closes itself** when the $8 daily usage trigger fires (`POST /ops/usage-trigger`, signature-checked).
  Reopen it with `curl -X POST https://HOST/api/admin/open -H "Authorization: Bearer $ADMIN_TOKEN"`.
- **Hide a handle** from the leaderboard:
  `curl -X POST https://HOST/api/admin/hide -H "Authorization: Bearer $ADMIN_TOKEN" -H "content-type: application/json" -d '{"handle":"...","hidden":true}'`.
- **Backups:** a `VACUUM INTO` snapshot lands in `/data/backups/sphinx-YYYYMMDD.db` daily (first one a minute
  after boot), the newest 7 kept. Pull one with `fly ssh sftp get /data/backups/sphinx-YYYYMMDD.db`.
- **Logs:** `fly logs`. Every Sphinx diagnostic is prefixed `[sphinx]`; usage alerts read `ALERT usage trigger`.

## Costs (USD, list prices; check the promo credit against them)

| Item | Price | Note |
| --- | --- | --- |
| ConversationRelay | $0.07 / min | every connected minute, phone or browser |
| Inbound voice (local number) | $0.0085 / min | phone calls only |
| Voice JS SDK (browser) | $0.004 / min | browser calls only, instead of the inbound leg |
| Phone number (US local) | $1.15 / month | |
| Fly.io (shared-cpu-1x, 512 MB, 1 GB volume) | ~$3.84 / month | inside Fly's free $5 monthly allowance |
| Model spend (Anthropic) | capped at $3 / day | enforced in the shell; the judge is shed first |

A 5-minute phone call costs about 5 x (0.07 + 0.0085) = **$0.39** in Twilio charges; a browser call about
5 x (0.07 + 0.004) = **$0.37**. The $8 daily trigger therefore closes the line after roughly 20 such calls a day,
and the prepaid balance bounds everything else.
