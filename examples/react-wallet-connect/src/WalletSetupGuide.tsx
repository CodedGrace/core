/**
 * WalletSetupGuide — first-run setup guidance component.
 *
 * Shows adapter-specific prerequisites before the developer attempts a
 * connect call. When the adapter is already available the component renders
 * a ready confirmation. When the adapter is unavailable it renders an
 * ordered checklist of steps with links and code snippets.
 *
 * Usage:
 *   <WalletSetupGuide walletType={WalletType.FREIGHTER} isAvailable={false} />
 */

import React from "react";
import { WalletType } from "sorokit-core/wallet";
import {
  getAdapterSetupGuide,
  type AdapterSetupGuide,
} from "sorokit-core/wallet";

// Re-export type so callers don't need a second import.
export type { AdapterSetupGuide };

interface WalletSetupGuideProps {
  walletType: WalletType;
  /** Pass adapter.isAvailable() result. Component is intentionally stateless. */
  isAvailable: boolean;
}

export function WalletSetupGuide({ walletType, isAvailable }: WalletSetupGuideProps) {
  const guide = getAdapterSetupGuide(walletType, () => isAvailable);

  if (guide.readiness === "ready") {
    return (
      <div
        role="status"
        aria-label={`${guide.adapterName} is ready`}
        style={styles.ready}
      >
        <span aria-hidden="true">✓</span>{" "}
        <strong>{guide.adapterName}</strong> is installed and ready.{" "}
        {guide.nextAction}
      </div>
    );
  }

  return (
    <section aria-label={`${guide.adapterName} setup required`} style={styles.card}>
      <h3 style={styles.heading}>
        <span aria-hidden="true">⚠</span> {guide.adapterName} not detected
      </h3>
      <p style={styles.intro}>
        Complete the steps below before calling <code>connect()</code>.
      </p>

      <ol style={styles.list}>
        {guide.setupSteps.map((step, index) => (
          <li key={index} style={styles.listItem}>
            <strong style={styles.stepLabel}>{step.label}</strong>
            <pre style={styles.code} aria-label={`Step ${index + 1}: ${step.label}`}>
              {step.action}
            </pre>
          </li>
        ))}
      </ol>

      {guide.installUrl && (
        <p style={styles.link}>
          <a
            href={guide.installUrl}
            target="_blank"
            rel="noopener noreferrer"
            aria-label={`Open ${guide.adapterName} installation page`}
          >
            Open {guide.adapterName} installation page ↗
          </a>
        </p>
      )}
    </section>
  );
}

const styles: Record<string, React.CSSProperties> = {
  ready: {
    padding: "0.6rem 0.9rem",
    borderRadius: 6,
    background: "#edfcf0",
    color: "#155724",
    marginBottom: "1rem",
    fontSize: 13,
  },
  card: {
    padding: "0.9rem 1rem",
    borderRadius: 6,
    background: "#fff8ec",
    border: "1px solid #fad38a",
    marginBottom: "1rem",
    fontSize: 13,
  },
  heading: {
    margin: "0 0 0.4rem",
    fontSize: 14,
    color: "#7a4b00",
  },
  intro: {
    margin: "0 0 0.75rem",
    color: "#555",
  },
  list: {
    margin: "0 0 0.75rem",
    paddingLeft: "1.25rem",
  },
  listItem: {
    marginBottom: "0.75rem",
  },
  stepLabel: {
    display: "block",
    marginBottom: "0.25rem",
    color: "#333",
  },
  code: {
    margin: 0,
    padding: "0.5rem 0.6rem",
    background: "#f5f5f5",
    borderRadius: 4,
    fontSize: 12,
    overflowX: "auto",
    whiteSpace: "pre-wrap",
    wordBreak: "break-word",
  },
  link: {
    margin: 0,
  },
};
