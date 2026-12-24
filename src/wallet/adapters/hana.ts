/**
 * Hana wallet adapter.
 *
 * Hana is a Stellar-compatible extension wallet.
 * Wraps the SWK instance provided by the consumer.
 */

import { WalletType } from "../types";
import type {
  WalletAdapter,
  SignTransactionInput,
  SWKInstance,
} from "../types";
import { ok, err, SorokitErrorCode } from "../../shared/response";
import type { SorokitResult } from "../../shared/response";
import { isBrowser } from "../../shared";
import { swkSignTransaction, describeSignFailure } from "./swkSign";
import { getSharedSigningPromptQueue } from "./signingPromptQueue";
import type { SigningPromptQueue, SigningPromptQueueConfig, SigningPromptQueueState } from "./signingPromptQueue";

function describeHanaFailure(action: "connection" | "signing", cause: unknown): string {
  return describeSignFailure("Hana", action, cause);
}

export class HanaAdapter implements WalletAdapter {
  readonly walletType = WalletType.HANA;

  /**
   * Serializes concurrent signing prompts behind a single FIFO queue shared
   * with every HanaAdapter instance (#279).
   */
  private readonly _signingQueue: SigningPromptQueue;

  constructor(
    private readonly kit: SWKInstance,
    signingQueueConfig?: SigningPromptQueueConfig,
  ) {
    this._signingQueue = getSharedSigningPromptQueue(WalletType.HANA, signingQueueConfig);
  }


  isAvailable(): boolean {
    return isBrowser();
  }

  async connect(): Promise<SorokitResult<string>> {
    if (!this.isAvailable()) {
      return err(
        SorokitErrorCode.WALLET_BROWSER_ONLY,
        "Hana requires a browser environment.",
      );
    }
    try {
      const { address } = await this.kit.getAddress();
      return ok(address);
    } catch (cause) {
      return err(
        SorokitErrorCode.WALLET_CONNECT_FAILED,
        describeHanaFailure("connection", cause),
        cause,
      );
    }
  }

  async disconnect(): Promise<SorokitResult<undefined>> {
    return ok(undefined);
  }

  async signTransaction(
    input: SignTransactionInput,
  ): Promise<SorokitResult<string>> {
    if (!this.isAvailable()) {
      return err(
        SorokitErrorCode.WALLET_BROWSER_ONLY,
        "Hana requires a browser environment.",
      );
    }
    return this._signingQueue.run(
      "Hana",
      () => swkSignTransaction(this.kit, "Hana", input),
      { signal: input.signal },
    );
  }

  /** Snapshot of the shared Hana signing prompt queue (#279). */
  getSigningQueueState(): SigningPromptQueueState {
    return this._signingQueue.getState();
  }
}
