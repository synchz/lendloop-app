"use client";

import { useState } from "react";

import { errorCodeOf } from "@/features/tools/messages";

import { describeRequestError } from "./messages";

/*
 * Runs one change at a time and keeps what the views show: which request is
 * being changed, the polite result of the last success, and the server's answer
 * when it refused. Nothing here decides anything; a refusal is the server's.
 */
export function useActionRunner() {
  const [busyId, setBusyId] = useState<string | null>(null);
  const [status, setStatus] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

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
    }
  }

  return { busyId, status, error, run };
}
