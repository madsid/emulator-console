import { useCallback } from 'react';
import type { InstanceInfo } from '../../../src/shared/types';
import { isSafeReadOperation } from '../../../src/shared/ops';
import { api, ApiError, invokeAll, invokeOrThrow } from '../lib/api';
import { useApp } from '../lib/app-context';

/**
 * Helpers for dedicated service views. Reads are not recorded in the request
 * log; writes follow the "record console calls" setting and respect read-only mode.
 */
export function useService(instance: InstanceInfo, service: string) {
  const { settings, notify } = useApp();
  const readOnly = Boolean(settings?.readOnly);

  const read = useCallback(<T = Record<string, unknown>>(operation: string, input: Record<string, unknown> = {}) =>
    invokeOrThrow<T>(instance.id, service, operation, input, false), [instance.id, service]);

  const readAll = useCallback(<T>(operation: string, input: Record<string, unknown>, itemsKey: string, tokenIn?: string, tokenOut?: string) =>
    invokeAll<T>(instance.id, service, operation, input, itemsKey, tokenIn, tokenOut), [instance.id, service]);

  /** Runs a write and shows a flash message; throws so forms can show inline errors. */
  const write = useCallback(async <T = Record<string, unknown>>(operation: string, input: Record<string, unknown>, success?: string): Promise<T> => {
    if (readOnly && !isSafeReadOperation(operation)) throw new ApiError(403, 'Read-only mode is on. Turn it off in Settings to make changes.');
    const r = await api.invoke(instance.id, service, operation, input);
    if (!r.ok) throw new ApiError(r.status, r.error ? `${r.error.code}: ${r.error.message}` : `HTTP ${r.status}`);
    if (success) notify({ type: 'success', content: success, autoDismissMs: 4000 });
    return (r.output ?? {}) as T;
  }, [instance.id, service, readOnly, notify]);

  return { read, readAll, write, readOnly };
}
