"use client";

import { useState } from "react";

import { errorCodeOf } from "@/features/tools/messages";

import { describeRequestError } from "./messages";

/** A final step waiting for the person to confirm it: declining a request, or marking a loan returned. */
export type PendingConfirm = { id: string; action: "decline" | "return" };

/*
 * Runs one change at a time and keeps what the views show: which request is
 * being changed, the polite result of the last success, the server's answer
 * when it refused, and the final step waiting for confirmation. Nothing here
 * decides anything; a refusal is the server's.
 */
export function useActionRunner() {
  const [busyId, setBusyId] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<PendingConfirm | null>(null);

  async function run(id: string, work: () => Promise<string>): Promise<void> {
    if (busyId !== null) return;
    setBusyId(id);
    setStatus(null);
    setError(null);
    try {
      setStatus(await work());
    } catch (failure) {
      setError(describeRequestError(errorCodeOf(failure)));
    } finally {
      setBusyId(null);
      setConfirm(null);
    }
  }

  function askConfirm(id: string, action: PendingConfirm["action"]): void {
    setError(null);
    setConfirm({ id, action });
  }

  function cancelConfirm(): void {
    setConfirm(null);
  }

  return { busyId, status, error, run, confirm, askConfirm, cancelConfirm };
}
