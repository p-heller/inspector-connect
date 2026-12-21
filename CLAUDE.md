# Inspector Connect: notes for Claude

- Next.js 16 app router, deployed like Callback-HQ (Vercel + Supabase). Read `node_modules/next/dist/docs/` before using unfamiliar Next APIs.
- `src/lib/core` must stay framework-free (no `process.env`, no Supabase, no Next imports) so the MCP, chat and voice channels share it and tests can inject `fetch` and the clock.
- Every new channel goes through `runOperation()` in `src/lib/server/run.ts`.
- Never retry an ISN POST. Never store client PII in `booking_events`. Never return `_debug` to an AI client (use `publicResult`).
- Install with `npm install` (`.npmrc` sets legacy-peer-deps; npm 10 otherwise crashes on the MCP SDK peer tree).
- `npm test` must pass before pushing.
