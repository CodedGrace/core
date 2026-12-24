/**
 * Generated TypeScript types for the Sorokit Server API.
 *
 * DO NOT EDIT MANUALLY.
 *
 * Regenerate with:
 *   npx openapi-typescript apps/server/src/routes/openapi.ts \
 *     --output examples/api-clients/generated/api.d.ts
 *
 * CI will fail if this file is out of sync with the schema.
 *
 * Schema version: 0.1.0
 * Generated: 2025-01-01T00:00:00.000Z (placeholder – regenerate to update)
 */

export interface paths {
  "/health": {
    get: operations["getHealth"];
  };
  "/account/{publicKey}": {
    get: operations["getAccount"];
  };
  "/transaction/submit": {
    post: operations["submitTransaction"];
  };
}

export interface components {
  schemas: {
    HealthResponse: {
      status: "ok";
      timestamp: string;
    };
    AccountResponse: {
      publicKey: string;
      sequence: string;
      balances: Array<{
        asset: string;
        balance: string;
      }>;
    };
    SubmitTransactionRequest: {
      xdr: string;
    };
    SubmitTransactionResponse: {
      hash: string;
      status: "PENDING" | "SUCCESS" | "FAILED";
    };
  };
}

export interface operations {
  getHealth: {
    responses: {
      200: {
        content: {
          "application/json": components["schemas"]["HealthResponse"];
        };
      };
    };
  };
  getAccount: {
    parameters: {
      path: {
        publicKey: string;
      };
    };
    responses: {
      200: {
        content: {
          "application/json": components["schemas"]["AccountResponse"];
        };
      };
      404: { content: never };
    };
  };
  submitTransaction: {
    requestBody: {
      content: {
        "application/json": components["schemas"]["SubmitTransactionRequest"];
      };
    };
    responses: {
      200: {
        content: {
          "application/json": components["schemas"]["SubmitTransactionResponse"];
        };
      };
      400: { content: never };
    };
  };
}
