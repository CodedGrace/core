/**
 * WalletPermissionSummary — shows what a connect or sign action will do
 * before the user approves it in their wallet.
 *
 * Usage:
 *   <WalletPermissionSummary walletType={WalletType.FREIGHTER} operationType="connect" />
 */

import React from "react";
import { WalletType } from "sorokit-core/wallet";
import {
  getWalletPermissionSummary,
  type WalletOperationType,
  type WalletPermissionSummary,
} from "sorokit-core/wallet";

export type { WalletOperationType, WalletPermissionSummary };

interface WalletPermissionSummaryProps {
  walletType: WalletType;
  operationType: WalletOperationType;
}

export function WalletPermissionSummaryPanel({
  walletType,
  operationType,
}: WalletPermissionSummaryProps) {
  const summary = getWalletPermissionSummary(walletType, operationType);

  return (
    <section
      aria-label={summary.ariaLabel}
      style={styles.card}
    >
      <h3 style={styles.heading}>{summary.title}</h3>
      <p style={styles.description}>{summary.description}</p>

      <h4 style={styles.subheading}>This action will request:</h4>
      <ul style={styles.list} role="list" aria-label="Permissions requested">
        {summary.permissions.map((p, i) => (
          <li key={i} style={styles.listItem} aria-label={p.ariaLabel}>
            <span aria-hidden="true" style={p.optional ? styles.optionalIcon : styles.requiredIcon}>
              {p.optional ? "○" : "●"}
            </span>{" "}
            {p.label}
            {p.optional && (
              <span style={styles.optionalBadge} aria-label="optional">
                {" "}(optional)
              </span>
            )}
          </li>
        ))}
      </ul>

      {summary.notGranted.length > 0 && (
        <>
          <h4 style={styles.subheading}>This action will NOT:</h4>
          <ul style={styles.negativeList} role="list" aria-label="What will not be granted">
            {summary.notGranted.map((item, i) => (
              <li key={i} style={styles.negativeItem} aria-label={item}>
                <span aria-hidden="true">✗</span> {item}
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}

const styles: Record<string, React.CSSProperties> = {
  card: {
    padding: "0.9rem 1rem",
    borderRadius: 6,
    background: "#f7f9fc",
    border: "1px solid #c8d8ea",
    marginBottom: "1rem",
    fontSize: 13,
  },
  heading: {
    margin: "0 0 0.4rem",
    fontSize: 14,
    color: "#1a3a5c",
  },
  subheading: {
    margin: "0.75rem 0 0.3rem",
    fontSize: 12,
    fontWeight: 600,
    color: "#555",
    textTransform: "uppercase" as const,
    letterSpacing: "0.04em",
  },
  description: {
    margin: "0 0 0.5rem",
    color: "#333",
    lineHeight: 1.5,
  },
  list: {
    margin: 0,
    paddingLeft: "1.1rem",
    listStyle: "none",
  },
  listItem: {
    marginBottom: "0.3rem",
    color: "#222",
  },
  requiredIcon: {
    color: "#1a6faf",
    fontSize: 10,
  },
  optionalIcon: {
    color: "#888",
    fontSize: 10,
  },
  optionalBadge: {
    color: "#888",
    fontStyle: "italic" as const,
    fontSize: 11,
  },
  negativeList: {
    margin: 0,
    paddingLeft: "1.1rem",
    listStyle: "none",
  },
  negativeItem: {
    marginBottom: "0.25rem",
    color: "#555",
  },
};
