/** The app's React Query client: bigint-safe query keys, short staleness, two retries. */
import { QueryClient } from '@tanstack/react-query';
import { hashFn } from 'wagmi/query';

export function createQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: {
        // Query keys carry bigints (series ids, blocks): wagmi's hash function serializes them.
        queryKeyHashFn: hashFn,
        staleTime: 2_000,
        retry: 2,
      },
    },
  });
}
