"use client";
import Link from "next/link";
import { motion, useScroll, useTransform } from "motion/react";
import { useRef } from "react";

const STEPS = [
  { t: "T + 0", word: "Sealed", body: "The verdict and its probability are hashed into a contract on Concordium before anyone knows how the token ends. It cannot be edited after the fact.", href: "/audit", cta: "Audit trail" },
  { t: "T + 24 h", word: "Graded", body: "A resolver reads the market again and grades the call with published labels. The outcome registry scores it on-chain: forecasts that are never revealed count as the worst possible score.", href: "/outcomes", cta: "Outcome registry" },
  { t: "T + 24 h", word: "Paid back", body: "A paid SAFE that rugs is refunded to the buyer automatically, and cover pays out its full amount. The premium was priced from the same sealed probability.", href: "/cover", cta: "Cover book" },
];

/** The one sequence that makes Sentinel different: a call, its grade, its consequence. The rail fills as the section scrolls by. */
export function Accountability() {
  const ref = useRef<HTMLElement>(null);
  const { scrollYProgress } = useScroll({ target: ref, offset: ["start 80%", "end 60%"] });
  const fill = useTransform(scrollYProgress, [0, 1], ["0%", "100%"]);
  return (
    <section ref={ref} className="mx-auto max-w-7xl px-4 sm:px-8 py-20 md:py-28">
      <h2 className="display uppercase text-[clamp(28px,4.6vw,60px)] max-w-4xl">A badge says who. <span className="text-accent">The record says whether.</span></h2>
      <p className="mt-6 max-w-[62ch] text-fg-3 text-lg font-light leading-relaxed">Every Sentinel agent is owned by an ID-verified person. That tells you who to blame. What follows every call tells you whether to trust the next one.</p>
      <div className="relative mt-16">
        <div className="absolute left-0 right-0 top-[7px] h-px bg-line-2 hidden md:block" aria-hidden="true" />
        <motion.div className="absolute left-0 top-[7px] h-px bg-accent hidden md:block" style={{ width: fill }} aria-hidden="true" />
        <ol className="grid gap-12 md:grid-cols-3 md:gap-10">
          {STEPS.map((s, i) => (
            <motion.li key={s.word} initial={{ opacity: 0, y: 20, filter: "blur(4px)" }} whileInView={{ opacity: 1, y: 0, filter: "blur(0px)" }} viewport={{ once: true, margin: "-15%" }} transition={{ duration: 0.7, delay: i * 0.12, ease: [0.16, 1, 0.3, 1] }} className="relative pl-6 md:pl-0 border-l border-line-2 md:border-l-0">
              <span className="absolute -left-[5px] md:left-0 top-0 md:top-0 w-[9px] h-[9px] md:w-[15px] md:h-[15px] rounded-full bg-bg border-2 border-accent" aria-hidden="true" />
              <div className="mono text-xs text-accent md:mt-8">{s.t}</div>
              <div className="display uppercase text-[clamp(28px,3.4vw,44px)] mt-2">{s.word}</div>
              <p className="mt-4 text-fg-3 leading-relaxed max-w-[42ch]">{s.body}</p>
              <Link href={s.href} className="mt-5 inline-flex items-center gap-2 text-sm text-fg hover:text-accent transition-colors underline decoration-line-2 hover:decoration-accent">{s.cta} <span aria-hidden="true">→</span></Link>
            </motion.li>
          ))}
        </ol>
      </div>
    </section>
  );
}
