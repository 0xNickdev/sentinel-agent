"use client";
import Link from "next/link";
import { useEffect, useRef } from "react";

/** Giant typographic footer: SENTINEL in dots that react to the cursor. */
export function Footer() {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = ref.current; if (!canvas) return;
    const ctx = canvas.getContext("2d"); if (!ctx) return;
    const reduced = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    let raf = 0, w = 0, h = 0, dpr = Math.min(1.5, window.devicePixelRatio || 1);
    const mouse = { x: -9999, y: -9999 };
    let points: Array<{ x: number; y: number; s: number }> = [];

    const layout = () => {
      w = canvas.clientWidth; h = Math.round(w * 0.18);
      canvas.width = w * dpr; canvas.height = h * dpr; canvas.style.height = `${h}px`;
      // Rasterise the word once at low resolution and sample it into a dot grid.
      const off = document.createElement("canvas");
      const pitch = Math.max(6, Math.round(w / 140));
      off.width = Math.ceil(w / pitch); off.height = Math.ceil(h / pitch);
      const o = off.getContext("2d")!;
      o.fillStyle = "#fff"; o.textBaseline = "middle"; o.textAlign = "center";
      const family = getComputedStyle(document.documentElement).getPropertyValue("--font-unbounded") || "monospace";
      // Fit both ways: the word's height to the canvas, and its width to 94% of it (a wide display face overflows otherwise).
      let size = Math.round(off.height * 1.05);
      o.font = `800 ${size}px ${family}`;
      const fit = (off.width * 0.94) / Math.max(1, o.measureText("SENTINEL").width);
      if (fit < 1) { size = Math.floor(size * fit); o.font = `800 ${size}px ${family}`; }
      o.fillText("SENTINEL", off.width / 2, off.height / 2);
      const img = o.getImageData(0, 0, off.width, off.height).data;
      points = [];
      for (let y = 0; y < off.height; y++) for (let x = 0; x < off.width; x++) if (img[(y * off.width + x) * 4 + 3]! > 90) points.push({ x: x * pitch + pitch / 2, y: y * pitch + pitch / 2, s: pitch * 0.34 });
    };
    const draw = () => {
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, w, h);
      for (const p of points) {
        const d = Math.hypot(p.x - mouse.x, p.y - mouse.y);
        const k = reduced ? 1 : d < 120 ? 1 + 0.6 * (1 - d / 120) : 1;
        ctx.fillStyle = d < 60 && !reduced ? "#0aeb06" : "#3a3a3a";
        ctx.beginPath(); ctx.arc(p.x, p.y, p.s * k, 0, Math.PI * 2); ctx.fill();
      }
    };
    // Nothing moves on its own: draw once, then only when the pointer does (at most once a frame).
    const schedule = () => { if (!raf) raf = requestAnimationFrame(() => { raf = 0; draw(); }); };
    const onMove = (e: PointerEvent) => { const r = canvas.getBoundingClientRect(); mouse.x = e.clientX - r.left; mouse.y = e.clientY - r.top; if (!reduced) schedule(); };
    const onLeave = () => { mouse.x = -9999; mouse.y = -9999; schedule(); };
    const ro = new ResizeObserver(() => { layout(); draw(); });
    ro.observe(canvas);
    document.fonts?.ready.then(() => { layout(); draw(); });
    layout(); draw();
    canvas.addEventListener("pointermove", onMove); canvas.addEventListener("pointerleave", onLeave);
    return () => { cancelAnimationFrame(raf); ro.disconnect(); canvas.removeEventListener("pointermove", onMove); canvas.removeEventListener("pointerleave", onLeave); };
  }, []);

  return (
    <footer className="hairline mt-24">
      <div className="mx-auto max-w-7xl px-4 sm:px-8 py-14 grid gap-10 md:grid-cols-3 text-sm">
        <div>
          <div className="display text-lg mb-3">SENTINEL<span className="text-accent">.</span></div>
          <p className="text-fg-3 max-w-xs leading-relaxed">The grader of agents. Ask it before you pay one. Its own rug swarm is graded agent #1: every verdict sealed on Concordium, graded, and backed by cover.</p>
        </div>
        <div className="grid grid-cols-2 gap-6">
          <ul className="space-y-2 text-fg-2">
            <li><Link href="/outcomes" className="hover:text-fg">Outcome registry</Link></li>
            <li><Link href="/cover" className="hover:text-fg">Rug cover</Link></li>
            <li><Link href="/audit" className="hover:text-fg">Audit trail</Link></li>
            <li><Link href="/track" className="hover:text-fg">Track record</Link></li>
            <li><Link href="/agents" className="hover:text-fg">Agents & badges</Link></li>
            <li><Link href="/docs" className="hover:text-fg">Docs · MCP · A2A · x402</Link></li>
            <li><Link href="/verify" className="hover:text-fg">Verified creators</Link></li>
          </ul>
          <ul className="space-y-2 text-fg-2">
            <li><a href="https://testnet.ccdscan.io" className="hover:text-fg" target="_blank" rel="noreferrer">CCDScan testnet</a></li>
            <li><a href="https://agent-registry-mcp.concordium.com/docs" className="hover:text-fg" target="_blank" rel="noreferrer">Concordium Agent Registry</a></li>
            <li><a href="https://github.com/0xNickdev/sentinel-agent" className="hover:text-fg" target="_blank" rel="noreferrer">Source</a></li>
          </ul>
        </div>
        <div className="md:text-right text-fg-3">
          <div className="inline-flex items-center gap-2 pill pill-ghost"><span className="dot" /> Verified by Concordium</div>
          <p className="mt-3">Encode × Concordium · Trusted Agents Hackathon 2026</p>
        </div>
      </div>
      <canvas ref={ref} className="block w-full cursor-crosshair" aria-hidden="true" />
    </footer>
  );
}
