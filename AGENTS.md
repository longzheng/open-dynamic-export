# Open Dynamic Export

This TypeScript app uses site meter and inverter readings to control solar export. The pnpm workspace contains the Express API in `backend/` and the React dashboard in `frontend/`. In production, Express serves both on one port.

## Set up a checkout

Use Node.js 26 and the pnpm version pinned by `packageManager` in [package.json](package.json). Run commands from the repository root.

```sh
pnpm install --frozen-lockfile
test -e .env || cp .env.example .env
```

Lint, builds and tests work without `config/config.json` or live devices. Keep local config, credentials and private keys out of Git.

### Running the app locally

`pnpm run dev` starts the API on `SERVER_PORT` and Vite on port 5173. Vite proxies `/api` to Express. Use `pnpm run dev:frontend` for the UI alone or `pnpm run dev:backend` for the API and coordinator. Keep the working directory at the repository root so relative paths in `.env` still work.

**[The example config](config/config.example.json) enables inverter writes even with empty setpoints.** Before running `pnpm run dev`, `pnpm run dev:backend` or `pnpm start` (after a build), follow the [quick start](README.md#quick-start).

- Use test endpoints and set `inverterControl.enabled` to `false` in your local `$CONFIG_DIR/config.json`.
- Leave InfluxDB unset or use a disposable bucket. [Startup can change data retention](docs/guide/index.md#influxdb-history).

## Code conventions and control flow

- Use `import type` for type-only imports and `.js` extensions for relative imports in server TypeScript (NodeNext). In the UI, `@/` resolves to `frontend/src/`. Use the API and generated types for data shared between packages. Keep server imports out of the UI.
- Start in `backend/src/coordinator/index.ts` for polling and shutdown. Device adapters live in `backend/src/inverter/` and `backend/src/meters/`. MQTT inverters provide readings only.
- Trace power limits from `backend/src/setpoints/` to `backend/src/coordinator/helpers/inverterController.ts`. Site power is positive for import and negative for export. After combining limits, the controller can raise the export limit to `battery.chargeBufferWatts`.
- Check [Runtime state machines](STATE_MACHINES.md) before changing timers, retries or cancellation. Power regulation needs fresh site and inverter samples. Disconnect and de-energize commands still apply without them.
- For CSIP-AUS recovery in `backend/src/setpoints/csipAus/` and `backend/src/sep2/`, test cold starts separately from outages. A running client retains scheduled events through an outage. A cold start can restore defaults but must fetch events again.
- Validate environment variables in `backend/src/helpers/env.ts` and document them in `.env.example`. Update affected examples and [configuration docs](docs/configuration/) when changing config.

## Regenerate derived files

Edit the source, run its generator and include the resulting tracked changes. Do not hand-edit generated files unless the workflow explicitly requires it.

| Source                                                  | Command                                | Tracked output                                        |
| ------------------------------------------------------- | -------------------------------------- | ----------------------------------------------------- |
| Valibot schema in `backend/src/helpers/configSchema.ts` | `pnpm run generate:config-json-schema` | `config.schema.json`                                  |
| TSOA controllers in `backend/src/api/controllers/`      | `pnpm run routes:generate`             | `frontend/src/api/schema.d.ts`                        |
| TanStack routes in `frontend/src/routes/`               | `pnpm run build`                       | `frontend/src/routeTree.gen.ts`                       |
| Upstream Amber OpenAPI spec                             | `pnpm run generate:amber-api`          | `backend/src/setpoints/negativeFeedIn/amber/api.d.ts` |

Root lint and build regenerate the API types and ignored `backend/src/tsoa/` files. TSOA retains the original OpenAPI nullability settings while the backend compiler uses strict null checks. Lint also rewrites `config.schema.json`. The Amber generator fetches the upstream spec separately.

## Verify changes

Cover behaviour changes in adjacent `*.test.ts` files. Use fake timers for scheduling and fixtures under `backend/tests/` for integrations. To run a focused suite, pass a filename filter as in `pnpm test --run inverterController`.

Format changed files with `pnpm exec oxfmt --write <paths>`. Before pushing, run the [core CI checks](.github/workflows/lint-test.yml) in order. `--run` keeps Vitest out of watch mode.

```sh
pnpm run lint
pnpm run build
pnpm test --run
```

- The root build runs Vite followed by the frontend type check. Run `pnpm --filter frontend run build` or `pnpm --filter backend run build` to check one package independently.
- Preview `docs/` changes with `pnpm run docs:dev` and verify them with `pnpm run docs:build`.
- Review `git status --short` and `git diff` for unexpected generated changes. CI runs `git diff --exit-code` after the build on a clean checkout.
