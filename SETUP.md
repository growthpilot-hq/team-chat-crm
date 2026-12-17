# Set up Team Chat

Team Chat is a shared WhatsApp inbox with customer tags and sales follow-up.
Each salesperson links their own WhatsApp by scanning a QR code.

The simplest setup runs everything on **one computer** that stays on. To use it from
anywhere, add a hosted website (step 7).

## What you need

- Node.js 22.19 or newer
- A free or paid [Supabase](https://supabase.com) project, and its command line tool
- The WhatsApp gateway, downloaded in step 1
- On a Mac, [Bun](https://bun.sh) for the helper (link and restart buttons in the app)

The gateway uses WhatsApp Web, not Meta's official API, so WhatsApp can restrict a number
that sends bulk or unwanted messages.

## 1. Download

```bash
git clone <this repository> team-chat
git clone https://github.com/rmyndharis/OpenWA.git gateway
git -C gateway checkout e789953
```

Keep the two folders next to each other.

## 2. Database

Create a Supabase project, then:

```bash
cd team-chat
npm ci
supabase link --project-ref <your project ref>
supabase db push
```

Then, in the Supabase website, and only after `db push` has finished:

1. Under Authentication, turn **off** "Allow new users to sign up".
2. Under Authentication, Users, choose **Add user**, enter the boss's email and a
   password, and tick "Auto Confirm User". This login becomes the owner.

Everyone else joins by invitation from inside Team Chat.

## 3. Settings

```bash
cp .env.local.example .env.local
```

Fill in the Supabase address and keys, `ENCRYPTION_KEY` (the file says how to make one)
and `META_APP_SECRET` (any long random text if you do not use Meta's API). Then remove
the `#` from these lines and fill them in: `GATEWAY_URL`, `GATEWAY_API_KEY`,
`GATEWAY_ADMIN_KEY`, `GATEWAY_WEBHOOK_SECRET`, `TEAM_CHAT_URL`.

## 4. WhatsApp gateway

Create the file `gateway/.env` with these lines. Use one long random text as the key, and
the same text for both `GATEWAY_API_KEY` and `GATEWAY_ADMIN_KEY` in step 3.

```
NODE_ENV=production
API_MASTER_KEY=<long random text>
SSRF_ALLOWED_HOSTS=localhost
```

```bash
cd ../gateway
npm ci
npm run build
node -r ../team-chat/scripts/gateway-local-only.cjs dist/main
```

The install downloads its own copy of Chrome, so it can take 10 minutes or more. The
`-r` part keeps the gateway private to this computer; never start it without it.

## 5. Start Team Chat

In a second window:

```bash
cd team-chat
npm run build
npm run start -- -p 3265 -H 127.0.0.1
```

Open http://localhost:3265 and sign in with the login from step 2. Invite staff from
Settings, Members.

## 6. Link WhatsApp

On a Mac, install the helper, then use **Link WhatsApp** in Settings, Members:

```bash
bash scripts/helper-install.sh
```

The computer must never sleep: in System Settings, stop it sleeping while plugged in, and
keep a laptop's lid open.

Without the helper, use `scripts/link-number.mjs` (instructions at the top of the file).

## 7. Optional: use it from anywhere

The office computer stays as above. A second copy of Team Chat runs online, using the
**same Supabase project**. Staff read and send there; the helper on the office computer
picks up each message and sends it. Nothing on the office computer is opened to the
internet. This needs a Mac with the helper from step 6.

Deploy the `team-chat` folder to [Vercel](https://vercel.com) (the timed jobs in
`vercel.json` need the Pro plan):

```bash
npx vercel deploy --prod
```

In the Vercel project's settings add:

- `NEXT_PUBLIC_SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`,
  `ENCRYPTION_KEY`, `META_APP_SECRET`: the same values as in `.env.local`
- `NEXT_PUBLIC_SITE_URL`: the website's address
- `CRON_SECRET`: a long random text
- `BOT_SENDING=off`: the website cannot send automatic messages itself

**Do not set any `GATEWAY_` value online.** Its absence is what makes the website hand
messages to the office computer. Then deploy once more so the settings apply, and add
the website's address in Supabase under Authentication, URL Configuration.

A message not picked up within 2 minutes is marked "Not sent" and is never sent late.
