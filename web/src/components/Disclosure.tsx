/**
 * A section that stays folded until asked for: a title, a one-line hint of what is inside, and a chevron.
 * Native <details>, so it works without JavaScript, is keyboard and screen-reader friendly, and finds in-page search.
 */
export function Disclosure({ title, hint, meta, open = false, children }: { title: string; hint?: string; meta?: React.ReactNode; open?: boolean; children: React.ReactNode }) {
  return (
    <details className="disclosure group border-t border-line" open={open}>
      <summary className="flex items-center gap-4 py-5 cursor-pointer list-none select-none">
        <div className="min-w-0 flex-1">
          <div className="text-[15px] font-semibold text-fg group-hover:text-accent transition-colors">{title}</div>
          {hint && <div className="mt-0.5 text-sm text-fg-4 truncate">{hint}</div>}
        </div>
        {meta && <div className="hidden sm:block shrink-0 mono text-xs text-fg-3">{meta}</div>}
        <svg className="shrink-0 text-fg-4 transition-transform duration-300 group-open:rotate-180" width="16" height="16" viewBox="0 0 16 16" aria-hidden="true"><path d="M4 6l4 4 4-4" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" /></svg>
      </summary>
      <div className="disclosure-body pb-8">{children}</div>
    </details>
  );
}
