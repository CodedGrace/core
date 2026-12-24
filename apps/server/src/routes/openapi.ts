/**
 * OpenAPI 3.1 schema for the Sorokit server API.
 *
 * This file is the single source of truth for the HTTP API surface.
 * The TypeScript client in examples/api-clients/ is generated from it.
 *
 * To regenerate the client after changing this schema:
 *   npx openapi-typescript apps/server/src/routes/openapi.ts \
 *     --output examples/api-clients/generated/api.d.ts
 *
 * CI enforces that the generated file is up-to-date (see .github/workflows/openapi-client.yml).
 */

export const openApiSchema = {
  openapi: "3.1.0",
  info: {
    title: "Sorokit Server API",
    version: "0.1.0",
    description: "HTTP API for Sorokit server-side operations.",
  },
  paths: {
    "/health": {
      get: {
        operationId: "getHealth",
        summary: "Health check",
        responses: {
          "200": {
            description: "Service is healthy",
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  properties: {
                    status: { type: "string", enum: ["ok"] },
                    timestamp: { type: "string", format: "date-time" },
                  },
                  required: ["status", "timestamp"],
                },
              },
            },
          },
        },
      },
    },
    "/account/{publicKey}": {
      get: {
        operationId: "getAccount",
        summary: "Fetch a Stellar account",
        parameters: [
          {
            name: "publicKey",
            in: "path",
            required: true,
            schema: { type: "string" },
            description: "Stellar public key (G...)",
          },
        ],
        responses: {
          "200": {
            description: "Account data",
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  properties: {
                    publicKey: { type: "string" },
                    sequence: { type: "string" },
                    balances: {
                      type: "array",
                      items: {
                        type: "object",
                        properties: {
                          asset: { type: "string" },
                          balance: { type: "string" },
                        },
                        required: ["asset", "balance"],
                      },
                    },
                  },
                  required: ["publicKey", "sequence", "balances"],
                },
              },
            },
          },
          "404": { description: "Account not found" },
        },
      },
    },
    "/transaction/submit": {
      post: {
        operationId: "submitTransaction",
        summary: "Submit a signed transaction XDR",
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                type: "object",
                properties: {
                  xdr: { type: "string", description: "Base64-encoded transaction XDR" },
                },
                required: ["xdr"],
              },
            },
          },
        },
        responses: {
          "200": {
            description: "Transaction submitted",
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  properties: {
                    hash: { type: "string" },
                    status: { type: "string", enum: ["PENDING", "SUCCESS", "FAILED"] },
                  },
                  required: ["hash", "status"],
                },
              },
            },
          },
          "400": { description: "Invalid XDR or transaction error" },
        },
      },
    },
  },
} as const;

export type OpenApiSchema = typeof openApiSchema;
