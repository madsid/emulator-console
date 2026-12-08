# Contributing

Thanks for helping. Bug reports, fixes and new service views are all welcome.

## Setup

```sh
npm install
npm run dev
```

You need Node.js 22.13+ and a local [AWS Emulator](https://docs.aws.amazon.com/emulator/latest/userguide/getting-started.html). `npm run dev` starts the API on `127.0.0.1:4590` (restarts on change) and Vite on `127.0.0.1:5173`.

## Before you open a pull request

```sh
npm run check                                           # typecheck, lint, unit tests
AWS_EMULATOR_BIN=$(command -v aws-emulator) npm test    # plus integration tests
```

- Keep pull requests focused, and add a test for behavior changes in `src/server`.
- UI uses [Cloudscape](https://cloudscape.design) components with the default theme. Prefer existing helpers in `web/src/components/common.tsx` and `web/src/services/useService.ts`.
- Copy is sentence case, short, and says what happens ("Delete queue", not "Proceed").

## Layout

| Path | What |
|---|---|
| `src/server/` | CLI, Fastify API, discovery, recording proxy, request log, MCP server |
| `src/server/aws/` | Model-driven AWS protocol client (serialize, sign, parse) |
| `src/shared/` | Types and helpers shared with the UI |
| `web/src/pages/` | Top-level pages |
| `web/src/services/` | Rich service views (`registry.ts`) and the generic view |
| `catalog/` | Generated service catalog, baseline and pricing data |
| `scripts/` | Catalog and baseline generators |

## Adding a rich service view

1. Create `web/src/services/<Name>View.tsx` exporting a default component that takes `ServiceViewProps`.
2. Register it in `web/src/services/registry.ts` under the catalog service ID.
3. Use `useService(instance, '<id>')`: `read` for lists (not recorded), `write` for changes (respects read-only mode).

## Security issues

Don't file them publicly; see [SECURITY.md](SECURITY.md).
