"use client";
import { useSyncExternalStore } from "react";

/** matchMedia subscription; false on the server so SSR renders the default (pinned, animated) layout. */
export function useMedia(query: string): boolean {
  return useSyncExternalStore(
    (cb) => {
      const m = window.matchMedia(query);
      m.addEventListener("change", cb);
      return () => m.removeEventListener("change", cb);
    },
    () => window.matchMedia(query).matches,
    () => false,
  );
}
