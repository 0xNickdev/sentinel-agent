/** Section header: the title carries itself, one paragraph of copy beside it, an optional right-hand slot. */
export function Header({ title, copy, right }: { title: string; copy: string; right?: React.ReactNode }) {
  return (
    <div className="mb-10 grid gap-5 md:grid-cols-[minmax(0,1fr)_minmax(0,1fr)] md:items-end">
      <h2 className="display uppercase text-[clamp(28px,4.6vw,60px)]">{title}</h2>
      <div className="md:justify-self-end flex flex-col md:items-end gap-3">
        <p className="text-fg-3 max-w-xl md:text-right leading-relaxed">{copy}</p>
        {right}
      </div>
    </div>
  );
}

/** Top of an inner page: one big title, the page's promise in a sentence or two, optional actions. */
export function PageHead({ title, accent, copy, children }: { title: string; accent?: string; copy: React.ReactNode; children?: React.ReactNode }) {
  return (
    <header className="pt-10 md:pt-16 pb-10 md:pb-14 border-b border-line">
      <h1 className="display uppercase text-[clamp(32px,6.4vw,88px)] opacity-0 animate-fade-up" style={{ animationDelay: "0.05s" }}>
        {title}{accent && <> <span className="text-accent">{accent}</span></>}
      </h1>
      <div className="mt-5 md:mt-7 max-w-[68ch] text-fg-3 text-base md:text-lg font-light leading-relaxed opacity-0 animate-fade-up" style={{ animationDelay: "0.18s" }}>{copy}</div>
      {children && <div className="mt-7 flex flex-wrap gap-3 opacity-0 animate-fade-up" style={{ animationDelay: "0.3s" }}>{children}</div>}
    </header>
  );
}
