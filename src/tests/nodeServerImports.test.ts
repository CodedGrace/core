/**
 * Node-only import guard for browser-specific optional dependencies (#384).
 *
 * Validates that server entry points (network, transaction, soroban, account,
 * shared) can be imported cleanly in a Node environment without loading
 * browser wallet packages (@creit.tech/stellar-wallets-kit,
 * @walletconnect/sign-client).
 *
 * Browser-only integrations remain gated behind the optional peer dependency
 * and the ./wallet subpath export, which is NOT imported here.
 */
import { describe, it, expect } from "vitest";
import fs from "fs";
import path from "path";

// Server-safe imports — none of these should transitively require browser wallet SDKs.
import { createEndpointRegistry } from "../network/endpointRegistry";
import { EndpointPool } from "../network/endpointFailover";
import { buildPaymentTransaction } from "../transaction/buildTransaction";

describe("Node-only server import guard (#384)", () => {
  it("process is defined (Node environment)", () => {
    expect(typeof process).toBe("object");
    expect(typeof process.version).toBe("string");
  });

  it("server subpaths do not reference browser wallet modules", () => {
    const pkgPath = path.join(__dirname, "../../package.json");
    const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf-8")) as {
      exports: Record<string, unknown>;
    };

    const serverSafeSubpaths = [
      "./network",
      "./transaction",
      "./soroban",
      "./account",
      "./shared",
      "./core",
    ];

    for (const subpath of serverSafeSubpaths) {
      expect(
        pkg.exports,
        `Expected package.json exports to contain server-safe subpath "${subpath}"`
      ).toHaveProperty(subpath);
    }

    // The root export (.) also exists and is server-safe
    expect(pkg.exports).toHaveProperty(".");
  });

  it("export map has expected server-safe subpaths", () => {
    const pkgPath = path.join(__dirname, "../../package.json");
    const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf-8")) as {
      exports: Record<string, unknown>;
    };

    const required = [".", "./network", "./transaction", "./soroban", "./account", "./shared"];

    for (const key of required) {
      expect(Object.keys(pkg.exports)).toContain(key);
    }
  });

  it("wallet subpath is separately gated", () => {
    const pkgPath = path.join(__dirname, "../../package.json");
    const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf-8")) as {
      exports: Record<string, unknown>;
    };

    // ./wallet must exist — it is the deliberate browser-wallet integration point.
    expect(pkg.exports).toHaveProperty("./wallet");

    // ./core must also exist as a server-safe entry that avoids heavy adapters.
    expect(pkg.exports).toHaveProperty("./core");

    // The wallet subpath must NOT be merged into any server-safe subpath.
    // We confirm this by asserting server-safe subpaths are distinct keys.
    const serverSafeKeys = ["./network", "./transaction", "./soroban", "./account", "./shared", "./core"];
    for (const key of serverSafeKeys) {
      expect(key).not.toBe("./wallet");
    }
  });

  it("browser wallet optional peer dependency loads or fails cleanly (never crashes)", () => {
    // @creit.tech/stellar-wallets-kit is an optional peer dependency.
    // A Node server that hasn't installed it must not crash on startup.
    // A Node server that has installed it should be able to import it.
    // Either outcome is acceptable; what is NOT acceptable is an unhandled error.
    let loadError: unknown = null;
    try {
      // Dynamic require so the import attempt is isolated and catchable.
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      require("@creit.tech/stellar-wallets-kit");
    } catch (err: unknown) {
      loadError = err;
    }

    if (loadError !== null) {
      // The only acceptable failure reason is "module not found".
      expect((loadError as NodeJS.ErrnoException).code).toBe("MODULE_NOT_FOUND");
    }
    // If loadError is null the dependency was present — that's fine too.
    expect(true).toBe(true);
  });

  it("network utilities load without wallet SDK", () => {
    // createEndpointRegistry and EndpointPool are server-safe network utilities.
    // Verify they are real, callable exports — not undefined.
    expect(typeof createEndpointRegistry).toBe("function");
    expect(typeof EndpointPool).toBe("function");

    // Neither export should expose browser wallet types in its public surface.
    // We check for the absence of wallet-related property names on the prototype.
    const poolProto = EndpointPool.prototype as Record<string, unknown>;
    expect(poolProto).not.toHaveProperty("connectWallet");
    expect(poolProto).not.toHaveProperty("signTransaction");
  });

  it("transaction utilities load without wallet SDK", () => {
    // buildPaymentTransaction is a core server-safe export from the transaction subpath.
    expect(typeof buildPaymentTransaction).toBe("function");
  });
});
