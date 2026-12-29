import { useId, type ReactNode } from "react";

/*
 * One request row of My requests or Incoming requests. The card can take focus
 * from script (tabIndex -1, never by Tab), so a Decline or Mark returned that went
 * through can move focus here, where the new status is read, instead of losing it
 * with the button that asked. The element id comes from useId, so no request id
 * reaches the page.
 */
export function RequestCard({ children }: { children: (cardId: string) => ReactNode }) {
  const cardId = useId();
  return (
    <li id={cardId} className="request-card" tabIndex={-1}>
      {children(cardId)}
    </li>
  );
}
