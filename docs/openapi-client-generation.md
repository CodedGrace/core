# API Client Generation

The Sorokit server exposes a typed HTTP API defined in
`apps/server/src/routes/openapi.ts`.  A TypeScript client is generated from
this schema so consumers never hand-write fetch logic that can drift from the
server.

## Generated files

| File | Description |
|------|-------------|
| `apps/server/src/routes/openapi.ts` | Schema source of truth |
| `examples/api-clients/generated/api.d.ts` | Generated TypeScript types (commit this) |
| `examples/api-clients/sorokit-api-client.ts` | Typed client built on the generated types |
| `examples/api-clients/websocket-client.ts` | WebSocket example using the typed client |

## Regenerating the client

Run this after any change to `openapi.ts`:

```bash
npx openapi-typescript apps/server/src/routes/openapi.ts \
  --output examples/api-clients/generated/api.d.ts
```

Then commit the updated `api.d.ts`.

## CI enforcement

The `.github/workflows/openapi-client.yml` workflow runs on every push and
pull request.  It calls `node scripts/check-openapi-client.mjs`, which fails
if the schema version in `openapi.ts` does not match the version comment in
the generated file.

If CI fails with a sync error:

1. Regenerate the client (command above).
2. Commit the updated `examples/api-clients/generated/api.d.ts`.
3. Push the update.

## Using the generated client

```typescript
import { createSorokitApiClient } from './examples/api-clients/sorokit-api-client';

const client = createSorokitApiClient({ baseUrl: 'http://localhost:3000' });

// All calls are typed against the generated schema.
const account = await client.getAccount('GABC...');
console.log(account.balances);

const result = await client.submitTransaction({ xdr: 'base64-xdr...' });
console.log(result.hash, result.status);
```

## For third-party integrators

Point `openapi-typescript` (or any OpenAPI code generator) at the schema file
published with each release:

```bash
# Using openapi-typescript
npx openapi-typescript https://raw.githubusercontent.com/DevPreshie/core/main/apps/server/src/routes/openapi.ts \
  --output my-project/sorokit-api.d.ts

# Using openapi-generator-cli (alternative)
npx @openapitools/openapi-generator-cli generate \
  -i https://raw.githubusercontent.com/DevPreshie/core/main/apps/server/src/routes/openapi.ts \
  -g typescript-fetch \
  -o my-project/sorokit-client/
```

The schema `info.version` field tracks the API version independently of the
SDK package version.
