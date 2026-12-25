import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from "react";

// The browser's top layer escapes scrolling BB panels without a portal or a
// second copy of the host's theme. Keep content unmounted while closed.
const opening = "quota-share:show-info";

export function Info({ label, children }: { label: string; children: ReactNode }) {
  const [mode, setMode] = useState<"peek" | "pinned" | null>(null);
  const id = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLSpanElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const cancel = () => clearTimeout(timer.current);
  useEffect(() => cancel, []);

  useLayoutEffect(() => {
    const box = panel.current;
    const button = trigger.current;
    if (!mode || !box || !button) return;
    const doc = button.ownerDocument;
    const win = doc.defaultView!;
    const hide = () => {
      cancel();
      setMode(null);
    };
    const outside = (e: Event) => {
      if (!e.composedPath().some((n) => n === box || n === button)) hide();
    };
    const escape = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.stopPropagation();
      hide();
      if (box.contains(doc.activeElement)) button.focus({ preventScroll: true });
    };
    const place = () => {
      const r = button.getBoundingClientRect();
      const margin = 8;
      const below = win.innerHeight - r.bottom - margin;
      const above = r.top - margin;
      const up = below < Math.min(280, box.scrollHeight + 2) && above > below;
      box.style.maxHeight = Math.max(0, (up ? above : below) - 5) + "px";
      const left = Math.min(r.left - 12, win.innerWidth - margin - box.offsetWidth);
      box.style.left = Math.max(margin, left) + "px";
      box.style.top = (up ? r.top - box.offsetHeight - 5 : r.bottom + 5) + "px";
    };

    doc.dispatchEvent(new Event(opening));
    box.showPopover?.();
    place();
    const resized = new ResizeObserver(place);
    resized.observe(box);
    const scroll = (e: Event) => {
      if (e.target !== box) hide();
    };
    doc.addEventListener(opening, hide);
    doc.addEventListener("pointerdown", outside, true);
    doc.addEventListener("focusin", outside, true);
    doc.addEventListener("keydown", escape, true);
    doc.addEventListener("scroll", scroll, true);
    win.addEventListener("resize", place);
    return () => {
      resized.disconnect();
      doc.removeEventListener(opening, hide);
      doc.removeEventListener("pointerdown", outside, true);
      doc.removeEventListener("focusin", outside, true);
      doc.removeEventListener("keydown", escape, true);
      doc.removeEventListener("scroll", scroll, true);
      win.removeEventListener("resize", place);
      if (box.hidePopover && box.matches(":popover-open")) box.hidePopover();
    };
  }, [mode]);

  return (
    <span
      className="aq-info"
      onPointerEnter={(e) => {
        cancel();
        if (!mode && e.pointerType === "mouse") timer.current = setTimeout(() => setMode("peek"), 260);
      }}
      onPointerLeave={() => {
        cancel();
        if (mode === "peek") timer.current = setTimeout(() => setMode(null), 180);
      }}
    >
      <button
        type="button"
        className="aq-info-trigger"
        aria-label={label}
        aria-expanded={!!mode}
        aria-controls={mode ? id : undefined}
        aria-haspopup="dialog"
        ref={trigger}
        onClick={(e) => {
          e.preventDefault();
          e.stopPropagation();
          cancel();
          setMode(mode === "pinned" ? null : "pinned");
        }}
      >
        <svg width="15" height="15" viewBox="0 0 16 16" aria-hidden="true" fill="none">
          <circle cx="8" cy="8" r="6.3" stroke="currentColor" strokeWidth="1.25" />
          <circle cx="8" cy="5" r=".85" fill="currentColor" />
          <path d="M8 7.5v3.7" stroke="currentColor" strokeWidth="1.45" strokeLinecap="round" />
        </svg>
      </button>
      {mode && (
        <span
          ref={panel}
          id={id}
          role="dialog"
          aria-label={label}
          popover="manual"
          className="aq-pop"
          onClick={(e) => e.stopPropagation()}
        >
          <span className="aq-pop-head">
            <strong>{label}</strong>
            <button
              type="button"
              className="aq-icon"
              aria-label="Close"
              onClick={() => {
                cancel();
                setMode(null);
                trigger.current?.focus({ preventScroll: true });
              }}
            >
              ×
            </button>
          </span>
          <span className="aq-pop-body">{children}</span>
        </span>
      )}
    </span>
  );
}
