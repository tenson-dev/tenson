import { useEffect, useEffectEvent } from "react";

export function usePageBounds(
  page: number,
  pageSize: number,
  total: number | undefined,
  onOverflow: (lastPage: number) => void,
) {
  // A pending query has no total yet. Treating it as zero would reset every deep link.
  const totalPages = Math.max(1, Math.ceil((total ?? 0) / pageSize));
  const correcting = total !== undefined && page > totalPages;
  const correctPage = useEffectEvent(onOverflow);
  useEffect(() => {
    if (correcting) correctPage(totalPages);
  }, [correcting, page, totalPages]);
  return { correcting, totalPages };
}
