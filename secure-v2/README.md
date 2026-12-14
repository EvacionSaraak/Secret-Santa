# Secret Santa — Secure v2

This is a **new, isolated replacement** for the original Secret Santa GitHub Pages / Firebase site. It preserves the essential experience: participant login, selecting a mystery box, seeing your assigned recipient, organizer overview, removing a claim, and starting a new event. It does not connect to or overwrite the 2025 Firebase database.

## Why a separate deployment?

GitHub Pages serves public static files and cannot keep an administrator password or gift assignments secret. Secure v2 runs the entire app on one Cloudflare Worker origin with a SQLite-backed Durable Object. The Worker enforces authorization and stores the gift assignments. **Do not deploy only the public folder to GitHub Pages**: its API must run alongside the Worker.

## First-time deployment

1. Sign in to Cloudflare: https://dash.cloudflare.com/.
2. Install Node.js 22+ on your computer. Clone or download this repository.
3. Open a terminal in the secure-v2 directory.
4. Run: npx wrangler login
5. Run: npm test
6. Choose a **new, randomly generated admin password**, not the publicly exposed 2025 password. Set it privately by running: npx wrangler secret put ADMIN_PASSWORD
7. Enter the password into the secure terminal prompt. It must be at least 16 characters. Never put it into source code or public files.
8. Run: npx wrangler deploy
9. Open the new URL returned by Wrangler, use Organizer login, and create a new event.

Cloudflare needs a Workers plan that supports Durable Objects. The Wrangler configuration declares a new SQLite-backed Durable Object class; it intentionally does not use the original Cloudflare Worker.

For local development, run npx wrangler dev. A local .dev.vars file containing ADMIN_PASSWORD is supported. Never commit .dev.vars or .env files.

## Starting over / entering new participants

1. Open the secure site and log in as organizer.
2. Optionally select Export assignment backup to save the current event.
3. Under Start a new event, enter the event name and one participant per line (2–200 unique names).
4. Type RESET EVENT, confirm, then **save the automatically downloaded CSV of participant access codes**. The codes are never stored in plaintext on the server and cannot be recovered.
5. Distribute each participant's individual name and access code privately.
6. To delete the secure event without immediately replacing it, select Delete event data and confirm DELETE EVENT.

Reset replaces the secure event and invalidates old participant sessions. It does **not** clear the original Firebase database. If you want the 2025 assignments removed, back them up, then open Firebase Console → original project → Realtime Database and delete the legacy secretSanta records. Also consider disabling the insecure old GitHub Pages application and securing the original Firebase rules.

## Security properties

- The admin password lives only in a Cloudflare Worker secret.
- Admin and participant tokens are random and stored as hashes, with a 12-hour expiration.
- Each participant has a separate randomly generated access code; only its hash is persisted.
- Regular participants cannot download unclaimed recipients or other participants' recipients.
- Server validates one box per participant, prevents self-gifting, and avoids leaving the last participant with only their own recipient.
- Claim operations and admin unclaim operations use Durable Object storage transactions.
- Reset, delete, backup and unclaim require valid administrator sessions.
- Cross-origin mutations are rejected and failed login attempts are throttled.

### Limitations

Protect the downloaded CSV. A leaked participant code can be used to impersonate the participant; there is no email-based identity verification. Rotate leaked admin passwords through Wrangler. Sessions created before an admin password change may remain valid until expiration (up to 12 hours). The app uses periodic refresh rather than WebSockets. If access codes are lost, reset the event and distribute fresh codes.

## Testing

Run npm test from secure-v2 to check JavaScript syntax and execute smoke tests. A GitHub Actions workflow is included. Tests must never use a production event.

## Existing application

The root index.html, script.js, Firebase integration, and earlier assignments are not changed by these new files. Retire or redirect GitHub Pages manually after confirming the new Cloudflare application works.
