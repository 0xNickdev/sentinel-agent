import Link from "next/link";

export const metadata = { title: "Sentinel · Not found" };

export default function NotFound() {
  return (
    <section className="mx-auto max-w-7xl px-4 sm:px-8 pt-40 pb-32">
      <p className="mono text-[11px] uppercase tracking-[0.14em] text-fg-4">404 · nothing sealed here</p>
      <h1 className="display mt-4 text-[clamp(2.4rem,6vw,5rem)] leading-[1.02]">Not found<span className="text-accent">.</span></h1>
      <p className="mt-5 max-w-[56ch] text-fg-3">This page is not on the record. Every verdict and every agent assessment has its own link; start from one of these.</p>
      <div className="mt-8 flex flex-wrap gap-3">
        <Link href="/" className="pill pill-accent">Home</Link>
        <Link href="/trust" className="pill pill-ghost">Should I pay?</Link>
        <Link href="/audit" className="pill pill-ghost">Audit trail</Link>
      </div>
    </section>
  );
}
