"use client";
import { useState } from "react";
import { isMint } from "@/lib/api";

/** The one CTA: a white input bar with a green submit. Paste detection flashes a chain chip. */
export function CheckPill({ onSubmit, disabled, size = "lg", defaultValue = "" }: { onSubmit: (mint: string) => void; disabled?: boolean; size?: "lg" | "sm"; defaultValue?: string }) {
  const [value, setValue] = useState(defaultValue);
  const [pasted, setPasted] = useState(false);
  const ok = isMint(value);
  const h = size === "lg" ? "h-14 md:h-16" : "h-11";
  return (
    <form
      onSubmit={e => { e.preventDefault(); if (ok && !disabled) onSubmit(value.trim()); }}
      className={`relative flex items-center ${h} rounded-xl bg-fg text-bg pl-5 pr-1.5 w-full max-w-2xl mx-auto shadow-[0_18px_50px_-20px_hsl(119_99%_46%/0.35)] transition-shadow focus-within:shadow-[0_0_0_3px_hsl(119_99%_46%/0.45)] ${pasted ? "shadow-[0_0_0_3px_hsl(119_99%_46%)]" : ""}`}
    >
      <input
        value={value}
        onChange={e => setValue(e.target.value)}
        onPaste={() => { setPasted(true); setTimeout(() => setPasted(false), 360); }}
        placeholder="Paste a Solana token address"
        spellCheck={false}
        autoComplete="off"
        className={`flex-1 bg-transparent outline-none font-mono ${size === "lg" ? "text-base md:text-lg" : "text-sm"} placeholder:text-neutral-500 caret-[hsl(119_80%_30%)]`}
        aria-label="Token mint address"
      />
      {value && (
        <span className={`hidden sm:inline-flex items-center gap-1 mr-2 h-7 px-2 rounded-md text-xs ${ok ? "bg-bg text-fg" : "bg-neutral-200 text-neutral-600"}`}>
          {ok ? <><span className="dot" /> solana</> : "not a mint"}
        </span>
      )}
      <button
        type="submit"
        disabled={!ok || disabled}
        className={`${size === "lg" ? "h-11 w-11 md:h-13 md:w-13" : "h-8 w-8"} shrink-0 rounded-lg grid place-items-center transition-[transform,filter] hover:brightness-110 active:scale-95 ${ok && !disabled ? "bg-accent text-[hsl(0_0%_4%)]" : "bg-neutral-200 text-neutral-400 cursor-not-allowed"}`}
        aria-label="Check token"
      >
        <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round"><path d="M5 12h14M13 5l7 7-7 7" /></svg>
      </button>
    </form>
  );
}
