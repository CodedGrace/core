import { describe, it, expect, vi } from "vitest";
import { createMockWalletAdapter } from "./mockClient";
import { err, SorokitErrorCode } from "../shared/response";

describe("createMockWalletAdapter — troubleshooting simulations", () => {
  it("returns isAvailable() as true by default", () => {
    const adapter = createMockWalletAdapter();
    expect(adapter.isAvailable()).toBe(true);
  });

  it("simulates extension not installed when isAvailable is overridden to false", () => {
    const adapter = createMockWalletAdapter();
    adapter.isAvailable.mockReturnValueOnce(false);
    expect(adapter.isAvailable()).toBe(false);
  });

  it("simulates WALLET_CONNECT_FAILED on connect", async () => {
    const adapter = createMockWalletAdapter();
    adapter.connect.mockResolvedValueOnce(
      err(SorokitErrorCode.WALLET_CONNECT_FAILED, "User dismissed the connection request.")
    );

    const result = await adapter.connect();

    expect(result.status).toBe("error");
    expect(result.error?.code).toBe(SorokitErrorCode.WALLET_CONNECT_FAILED);
  });

  it("simulates WALLET_SIGN_REJECTED on signTransaction", async () => {
    const adapter = createMockWalletAdapter();
    adapter.signTransaction.mockResolvedValueOnce(
      err(SorokitErrorCode.WALLET_SIGN_REJECTED, "User rejected signing.")
    );

    const result = await adapter.signTransaction("MOCK_XDR==");

    expect(result.status).toBe("error");
    expect(result.error?.code).toBe(SorokitErrorCode.WALLET_SIGN_REJECTED);
  });

  it("simulates WALLET_NOT_CONNECTED on signTransaction", async () => {
    const adapter = createMockWalletAdapter();
    adapter.signTransaction.mockResolvedValueOnce(
      err(SorokitErrorCode.WALLET_NOT_CONNECTED, "No wallet connected.")
    );

    const result = await adapter.signTransaction("MOCK_XDR==");

    expect(result.status).toBe("error");
    expect(result.error?.code).toBe(SorokitErrorCode.WALLET_NOT_CONNECTED);
  });
});
