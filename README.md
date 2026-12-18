# Team Chat

A shared WhatsApp® inbox with sales follow-up, for teams. Each salesperson links
their own number by scanning a QR code; the boss sees every chat.

**To install it, follow [SETUP.md](./SETUP.md).**

## What it does

- **Shared inbox.** Every staff number in one place. Staff see their own chats, the
  boss sees all of them.
- **Sales follow-up.** Stages from new lead to sold, next steps with reminders,
  appointments and no-shows.
- **Contacts.** Tags, notes, custom fields and CSV import.
- **Pipelines.** A board of deals linked to their chats.
- **Automations and flows.** Reply to keywords, wait, branch and tag without code.
- **AI replies.** Drafts and automatic answers, using your own OpenAI or Anthropic key.
- **Broadcasts.** Approved templates through Meta's official WhatsApp API.
- **Public API and MCP server.** Connect other software or an AI assistant.

The screens come in English, Korean, Brazilian Portuguese and Spanish. Set
`NEXT_PUBLIC_APP_LOCALE` to `en`, `ko`, `pt` or `es`.

## More help

- [Public API](./docs/public-api.md)
- [MCP server](./docs/mcp.md)
- [Docker](./docs/docker.md)
- [Sign-up and password emails](./docs/auth-emails.md)
- [Meta API: connection problems](./docs/whatsapp-connection-troubleshooting.md)
- [Meta API: several business accounts](./docs/multi-waba.md)
- [Reporting a security problem](./.github/SECURITY.md)

## Built with

Next.js 16, React 19, TypeScript, Tailwind v4 and Supabase.

## License

Proprietary. Copyright GrowthPilot, all rights reserved. See [LICENSE](./LICENSE). Some parts come from open-source software under its own licence; see [THIRD_PARTY_NOTICES.md](./THIRD_PARTY_NOTICES.md).

WhatsApp is a trademark of Meta. Team Chat is not affiliated with Meta.
