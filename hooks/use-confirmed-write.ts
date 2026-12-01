"use client";

import { useRef } from "react";
import { getSessionScope } from "@/lib/auth-storage";
import { newSecureUuid } from "@/lib/uuid";

type Attempt = { key: string; operationId: string; occurredAt: string };

/** Retain the command identity for a retry of the same open form. */
export function useConfirmedWrite() {
  const pending = useRef<Attempt | null>(null);

  return async function confirm<Result>(
    input: unknown,
    send: (attempt: Attempt) => Promise<Result>,
    operationId?: string | null,
  ) {
    const key = JSON.stringify([getSessionScope(), input]);
    if (pending.current?.key !== key) {
      pending.current = { key, operationId: operationId ?? newSecureUuid(), occurredAt: new Date().toISOString() };
    }
    const attempt = pending.current;
    const result = await send(attempt);
    if (pending.current === attempt) pending.current = null;
    return result;
  };
}
