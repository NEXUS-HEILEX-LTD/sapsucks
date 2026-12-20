import { useState } from 'react';

export interface TrpcCalls {
  query: (path: string, input: unknown, options?: { enabled?: boolean }) => unknown;
  mutate: (path: string, input: unknown) => unknown;
  invalidate?: (path: string) => unknown;
}

/**
 * A stand-in for the tRPC React client: every procedure path resolves; useQuery and the
 * mutations delegate to the given spies. Mutations mirror React Query: they keep their last
 * error in state and run onSuccess after a successful call.
 */
export function createTrpcProxy(calls: TrpcCalls): unknown {
  const make = (path: string[]): unknown => new Proxy(() => undefined, {
    get(_target, property: string) {
      if (property === 'useQuery') {
        return (input: unknown, options?: { enabled?: boolean }) => calls.query(path.join('.'), input, options);
      }
      if (property === 'useMutation') {
        return function useMockMutation(options?: { onSuccess?: (value: unknown) => unknown }) {
          const [error, setError] = useState<Error | null>(null);
          const run = async (input: unknown) => {
            try {
              const value = await calls.mutate(path.join('.'), input);
              setError(null);
              await options?.onSuccess?.(value);
              return value;
            } catch (caught) {
              setError(caught as Error);
              throw caught;
            }
          };
          return {
            mutateAsync: run,
            mutate: (input: unknown) => { run(input).catch(() => undefined); },
            isPending: false,
            error,
            reset: () => setError(null),
          };
        };
      }
      if (property === 'useUtils') return () => utilsProxy(calls);
      return make([...path, property]);
    },
  });
  return make([]);
}

/** useUtils(): every path resolves, and invalidate/refetch/reset resolve immediately. */
function utilsProxy(calls: TrpcCalls, path: string[] = []): unknown {
  return new Proxy(() => undefined, {
    get(_target, property: string) {
      if (property === 'invalidate') return async () => { calls.invalidate?.(path.join('.')); };
      if (property === 'refetch' || property === 'reset') return async () => undefined;
      return utilsProxy(calls, [...path, property]);
    },
  });
}

export function queryResult(data: unknown) {
  return { data, error: null, isLoading: false, isFetching: false, refetch: async () => undefined };
}

export function pageOf(rows: unknown[], page = 1, totalPages = 1) {
  return { data: rows, total: rows.length, page, pageSize: 20, totalPages };
}
