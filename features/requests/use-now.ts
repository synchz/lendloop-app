"use client";

import { useEffect, useState } from "react";

/*
 * The browser clock for display only ("Reminder recorded 2 days ago", the date
 * pickers' bounds), read once when the page opens and again every minute. The
 * server never takes a time from the client.
 */
export function useNow(intervalMs = 60_000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), intervalMs);
    return () => clearInterval(timer);
  }, [intervalMs]);
  return now;
}
