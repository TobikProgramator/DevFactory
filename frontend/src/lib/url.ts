"use client";

import { usePathname, useRouter, useSearchParams } from "next/navigation";
import * as React from "react";

/** A value kept in the URL's query string, so views are linkable and survive reloads. */
export function useQueryParam(key: string): [string | null, (value: string | null, patch?: Record<string, string | null>) => void] {
  const params = useSearchParams();
  const router = useRouter();
  const pathname = usePathname();
  const value = params.get(key);
  const set = React.useCallback((v: string | null, patch?: Record<string, string | null>) => {
    const next = new URLSearchParams(params.toString());
    const all = { [key]: v, ...(patch ?? {}) };
    for (const [k, x] of Object.entries(all)) {
      if (x == null || x === "") next.delete(k); else next.set(k, x);
    }
    const qs = next.toString();
    router.replace(qs ? `${pathname}?${qs}` : pathname, { scroll: false });
  }, [params, router, pathname, key]);
  return [value, set];
}
