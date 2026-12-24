# Account Subscription Lifecycle — Framework-Neutral Example

This example shows the complete lifecycle of a `subscribeToAccountEvents`
subscription: setup, state update, disconnect handling, and cleanup. The
pattern avoids listener leaks across re-renders and is independent of any
component library.

## Lifecycle phases

```
setup ──► emit state update ──► handle disconnect ──► cleanup
```

| Phase | What happens |
|---|---|
| **Setup** | Create an `AbortController`, call `subscribeToAccountEvents`, store the returned `EventSubscription` |
| **State update** | Callback fires with an `AccountEvent`; update app state |
| **Disconnect** | Horizon becomes unreachable; the stream yields error results silently — no crash |
| **Cleanup** | Call `subscription.unsubscribe()` or abort the `AbortController`; either stops the stream |

## Files

- `subscriptionManager.ts` — framework-agnostic class that manages setup,
  state, error tracking, and cleanup for a single account subscription
- `index.ts` — usage examples (vanilla, React-style effect, Vue-style lifecycle)

## Runtime assumptions

- Requires a browser `fetch` implementation or Node.js ≥ 18.
- The subscription uses polling (no WebSocket required).
- `subscribeToAccountEvents` does **not** throw on network errors — it yields
  error results, so cleanup via `unsubscribe()` is always safe.
- Calling `unsubscribe()` more than once is a no-op.
