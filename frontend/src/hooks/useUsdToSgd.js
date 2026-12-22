import { useQuery } from "@tanstack/react-query";
import { getFxRate } from "../api/client";
import { queryKeys } from "../api/queryKeys";

// Cached daily USD -> SGD exchange rate shared across Net Worth, Dashboard,
// Investments, and Stock Detail so SGD stays the canonical primary display.
export function useUsdToSgd() {
  const { data } = useQuery({
    queryKey: queryKeys.fx("USD", "SGD"),
    queryFn: () => getFxRate("USD", "SGD"),
    staleTime: 60 * 60 * 1000,
    retry: false,
  });
  return {
    rate: typeof data?.rate === "number" && data.rate > 0 ? data.rate : null,
    date: data?.date || null,
  };
}
