"use client";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useState } from "react";
import { LiveTicker } from "./LiveTicker";

const links = [
  { href: "/#check", label: "Check" },
  { href: "/trust", label: "Trust" },
  { href: "/outcomes", label: "Outcomes" },
  { href: "/cover", label: "Cover" },
  { href: "/track", label: "Track" },
  { href: "/agents", label: "Agents" },
  { href: "/docs", label: "Docs" },
];
const more = [
  { href: "/audit", label: "Audit trail" },
  { href: "/verify", label: "Verified creators" },
];

/** Fixed bar floating over the hero: transparent on top of the home scene, solid once the page scrolls or on inner pages. */
export function Nav() {
  const path = usePathname();
  const home = path === "/";
  const [scrolled, setScrolled] = useState(false);
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const on = () => setScrolled(window.scrollY > 24);
    on();
    window.addEventListener("scroll", on, { passive: true });
    return () => window.removeEventListener("scroll", on);
  }, []);
  useEffect(() => { setOpen(false); }, [path]);
  const solid = !home || scrolled || open;
  const active = (href: string) => href !== "/#check" && path.startsWith(href);
  return (
    <>
      <header className={`fixed top-0 inset-x-0 z-50 transition-[background-color,border-color,backdrop-filter] duration-300 border-b ${solid ? "bg-bg/85 backdrop-blur-md border-line" : "bg-transparent border-transparent"}`}>
        <div className="flex items-center justify-between gap-4 px-4 sm:px-8 lg:px-16 h-[72px]">
          <Link href="/" className="display text-lg sm:text-xl tracking-tight flex items-center gap-2.5 shrink-0" aria-label="Sentinel home">
            <Mark /> SENTINEL
          </Link>
          <nav className="hidden md:flex items-center gap-8" aria-label="Main">
            {links.map(l => (
              <Link key={l.href} href={l.href} className={`text-[12px] uppercase tracking-[0.2em] transition-colors ${active(l.href) ? "text-accent" : "text-fg-3 hover:text-fg"}`}>{l.label}</Link>
            ))}
          </nav>
          <div className="flex items-center gap-4 shrink-0">
            <LiveTicker />
            <Link href="/#check" className="hidden md:inline-flex items-center h-10 px-6 rounded-lg bg-nav-button text-fg text-[11px] uppercase tracking-[0.2em] font-semibold hover:bg-surface active:scale-[0.97] transition-all">Check a token</Link>
            <button type="button" className="md:hidden inline-flex items-center justify-center h-10 w-10 rounded-lg bg-nav-button text-fg" aria-expanded={open} aria-controls="mobile-nav" aria-label={open ? "Close menu" : "Open menu"} onClick={() => setOpen(o => !o)}>
              <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">{open ? <path d="M6 6l12 12M18 6L6 18" /> : <path d="M4 8h16M4 16h16" />}</svg>
            </button>
          </div>
        </div>
        {open && (
          <nav id="mobile-nav" className="md:hidden border-t border-line px-4 pb-6 pt-2 animate-fade-in" aria-label="Main">
            {[...links, ...more].map(l => (
              <Link key={l.href} href={l.href} className={`flex items-center justify-between h-12 border-b border-line text-sm uppercase tracking-[0.18em] ${active(l.href) ? "text-accent" : "text-fg-2"}`}>{l.label}<span className="text-fg-4" aria-hidden="true">→</span></Link>
            ))}
          </nav>
        )}
      </header>
      {!home && <div className="h-[72px]" aria-hidden="true" />}
    </>
  );
}

/** Sentinel's mark: a shield cut by the horizon line a verdict is graded against. */
export function Mark({ size = 18 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" aria-hidden="true">
      <path d="M12 2.5l8 3v6.2c0 4.6-3.3 8.4-8 9.8-4.7-1.4-8-5.2-8-9.8V5.5l8-3z" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" />
      <path d="M4.6 12.5h14.8" stroke="var(--accent)" strokeWidth="2.2" strokeLinecap="round" />
    </svg>
  );
}
