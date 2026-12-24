/**
 * Freighter wallet adapter.
 *
 * Freighter is the SDF-maintained browser extension wallet.
 * This adapter wraps the SWK instance provided by the consumer —
 * sorokit-core never instantiates SWK directly.
 *
 * Consumer responsibilities:
 * - Install @creit.tech/stellar-wallets-kit (peer dependency)
 * - Initialise StellarWalletsKit with the Freighter module
 * - Pass the kit instance to this adapter
 */

import { WalletType } from "../types";
import type {
  WalletAdapter,
  SignTransactionInput,
  SWKInstance,
} from "../types";
import { ok, err, SorokitErrorCode } from "../../shared/response";
import type { SorokitResult } from "../../shared/response";
import { isBrowser, isNetworkConnectivityError, isTimeoutError, toMessage } from "../../shared";
import { swkSignTransaction, describeSignFailure } from "./swkSign";
import { getSharedSigningPromptQueue } from "./signingPromptQueue";
import type { SigningPromptQueue, SigningPromptQueueConfig, SigningPromptQueueState } from "./signingPromptQueue";

function describeFreighterFailure(action: "connection" | "signing", cause: unknown): string {
  return describeSignFailure("Freighter", action, cause);
}

export class FreighterAdapter implements WalletAdapter {
  readonly walletType = WalletType.FREIGHTER;

  /**
   * Serializes concurrent signing prompts: the Freighter extension shows one
   * prompt at a time, so concurrent `signTransaction()` calls run in FIFO
   * order (or fail with `WALLET_SIGN_BUSY` in `"busy"` mode). Shared with
   * every FreighterAdapter instance because they drive the same extension.
   */
  private readonly _signingQueue: SigningPromptQueue;

  constructor(
    private readonly kit: SWKInstance,
    signingQueueConfig?: SigningPromptQueueConfig,
  ) {
    this._signingQueue = getSharedSigningPromptQueue(WalletType.FREIGHTER, signingQueueConfig);
  }


  isAvailable(): boolean {
    return isBrowser();
  }

  async connect(): Promise<SorokitResult<string>> {
    if (!this.isAvailable()) {
      return err(
        SorokitErrorCode.WALLET_BROWSER_ONLY,
        "Freighter requires a browser environment.",
      );
    }
    try {
      const { address } = await this.kit.getAddress();
      return ok(address);
    } catch (cause) {
      return err(
        SorokitErrorCode.WALLET_CONNECT_FAILED,
        describeFreighterFailure("connection", cause),
        cause,
      );
    }
  }

  async disconnect(): Promise<SorokitResult<undefined>> {
    // Freighter does not expose a programmatic disconnect.
    // Return success — state cleanup is the consumer's responsibility.
    return ok(undefined);
  }

  async signTransaction(
    input: SignTransactionInput,
  ): Promise<SorokitResult<string>> {
    if (!this.isAvailable()) {
      return err(
        SorokitErrorCode.WALLET_BROWSER_ONLY,
        "Freighter requires a browser environment.",
      );
    }
    return this._signingQueue.run(
      "Freighter",
      () => swkSignTransaction(this.kit, "Freighter", input),
      { signal: input.signal },
    );
  }

  /** Snapshot of the shared Freighter signing prompt queue (#279). */
  getSigningQueueState(): SigningPromptQueueState {
    return this._signingQueue.getState();
  }
}
