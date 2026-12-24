/**
 * Bundler-mode consumer fixture (#329).
 *
 * Compiled with `"module": "esnext"` and `"moduleResolution": "bundler"`
 * (see `tsconfig.bundler.json`). This is the configuration a browser
 * application built with Vite, webpack, Rollup, or esbuild uses: import
 * syntax is preserved (no Node-style extensions are emitted) while package
 * `exports` maps are still honored, selecting the `types` + `import`
 * conditions. Compiling this file proves bundler consumers can import the
 * public subpaths with both value and type-only imports.
 *
 * Type-checked only — never bundled or executed.
 */

import { createSorokitClient, ok } from "sorokit-core";
import type { SorokitResult } from "sorokit-core";

import { connectWallet } from "sorokit-core/wallet";
import type { WalletAdapter } from "sorokit-core/wallet";

import { getBalances } from "sorokit-core/account";
import type { AccountInfo } from "sorokit-core/account";

import { resolveNetwork } from "sorokit-core/network";
import type { NetworkType } from "sorokit-core/network";

import { loadModule } from "sorokit-core/lazy";
import type { LazyModuleName } from "sorokit-core/lazy";

import { formatAmount } from "sorokit-core/shared";
import type { FormatAmountOptions } from "sorokit-core/shared";

void createSorokitClient;
void ok;
const _rootResult: SorokitResult<number> | null = null;
void _rootResult;

void connectWallet;
const _walletAdapter: WalletAdapter | null = null;
void _walletAdapter;

void getBalances;
const _accountInfo: AccountInfo | null = null;
void _accountInfo;

void resolveNetwork;
const _networkType: NetworkType | null = null;
void _networkType;

void loadModule;
const _lazyName: LazyModuleName | null = null;
void _lazyName;

void formatAmount;
const _sharedOptions: FormatAmountOptions | null = null;
void _sharedOptions;
