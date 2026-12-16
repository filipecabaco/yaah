// The main area as split panes (src/lib/layout.ts). Every pane is laid out
// absolutely from the tree's geometry, keyed by its id, so splitting, closing and
// resizing never remount what a pane shows: its chat keeps its scroll position,
// its composer its draft. Dividers sit over the seams and resize by drag or keys.
import {
  createContext,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
} from "react";
import { Maximize2, Minimize2, X } from "lucide-react";
import { PaneHidden } from "@/components/pane-hidden";
import { Hint } from "@/components/shortcuts";
import { Button } from "@/components/ui/button";
import { clampRatio, paneRects, panesOf, setRatio, splitRects, type Layout, type Rect, type Split } from "@/lib/layout";
import { cn } from "@/lib/utils";

/** How far one arrow key moves a divider (Shift: further), as a share of its split. */
const STEP = 0.02;
const BIG_STEP = 0.1;

/** The interface size over its default (the root font size over 16px): pane minimums grow with it. */
const interfaceScale = () => parseFloat(getComputedStyle(document.documentElement).fontSize) / 16 || 1;

/** The pane a component is in: whether it's the zoomed one, and how to toggle that. Null outside a grid of several panes. */
const PaneZoom = createContext<{ zoomed: boolean; toggle: () => void } | null>(null);

const box = (r: Rect): CSSProperties => ({ left: `${r.x * 100}%`, top: `${r.y * 100}%`, width: `${r.w * 100}%`, height: `${r.h * 100}%` });

export function PaneGrid({
  layout,
  contents,
  labels,
  onFocus,
  onResize,
  onClose,
  zoomed = null,
  onToggleZoom,
}: {
  layout: Layout;
  /** What each pane shows, built by the app; the same elements while only a divider moves, so nothing inside re-renders. */
  contents: Record<string, ReactNode>;
  /** Each pane's accessible name ("Chat: …"), when there's more than one. */
  labels: Record<string, string>;
  onFocus: (id: string) => void;
  /** A divider's new ratio, once the drag ends (or per key). */
  onResize: (splitId: string, ratio: number) => void;
  /** The close button on a pane (there are several, and it isn't a terminal, diff, editor or UI, which have their own). */
  onClose: (id: string) => void;
  /** The pane filling the whole area while the others wait behind it (still mounted, so nothing reloads). */
  zoomed?: string | null;
  onToggleZoom?: (id: string) => void;
}) {
  const grid = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState({ w: 0, h: 0 });
  useLayoutEffect(() => {
    const el = grid.current;
    if (!el) return;
    const measure = () => setSize({ w: el.clientWidth, h: el.clientHeight });
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  // A drag in progress moves only this view; the layout gets the ratio when it ends.
  const [drag, setDrag] = useState<{ id: string; ratio: number } | null>(null);
  const root = drag ? setRatio(layout, drag.id, drag.ratio).root : layout.root;
  const rects = paneRects(root);
  const panes = panesOf(root);
  const many = panes.length > 1;
  const zoom = many && zoomed && rects.has(zoomed) ? zoomed : null;
  const full: Rect = { x: 0, y: 0, w: 1, h: 1 };

  return (
    <div ref={grid} className="relative min-h-0 min-w-0 flex-1 overflow-hidden">
      {panes.map((p) => {
        const focused = p.id === layout.focused;
        // Behind a zoomed pane: kept where it was (no resize, so terminals and scroll positions stay as they are), but unseen and unreachable.
        const behind = !!zoom && p.id !== zoom;
        const ownButtons = p.content?.kind !== "terminal" && p.content?.kind !== "diff" && p.content?.kind !== "editor" && p.content?.kind !== "ui";
        return (
          <section
            key={p.id}
            data-pane-id={p.id}
            data-focused={focused || undefined}
            data-many={many || undefined}
            data-zoomed={zoom === p.id || undefined}
            aria-label={many ? labels[p.id] : undefined}
            aria-hidden={behind || undefined}
            inert={behind}
            tabIndex={-1}
            // `contain: strict`: a pane has its own size, so what changes inside it (a streaming chat) lays out that pane, not the grid.
            className={cn(
              "group/pane absolute flex overflow-hidden bg-background [contain:strict] outline-none",
              behind && "invisible",
              zoom === p.id && "z-10",
            )}
            style={box(zoom === p.id ? full : rects.get(p.id)!)}
            // The close and zoom buttons act on their own pane without first making it the focused one.
            onPointerDownCapture={(e) => {
              if (!(e.target instanceof Element && e.target.closest("[data-pane-button]"))) onFocus(p.id);
            }}
            onFocusCapture={() => onFocus(p.id)}
          >
            <PaneHidden.Provider value={behind}>
              <PaneZoomScope zoomed={zoom === p.id} toggle={many && onToggleZoom ? () => onToggleZoom(p.id) : undefined}>
                {contents[p.id]}
              </PaneZoomScope>
            </PaneHidden.Provider>
            {/* Top-right of the pane, over its header row (chats leave room for it). Terminals, diffs, editors and UIs carry their own. */}
            {many && ownButtons && (
              <div className="absolute top-2 right-2 z-30 flex gap-1 text-muted-foreground opacity-60 group-focus-within/pane:opacity-100 group-hover/pane:opacity-100 group-data-zoomed/pane:opacity-100 has-focus-visible:opacity-100">
                {onToggleZoom && <ZoomButton zoomed={zoom === p.id} onClick={() => onToggleZoom(p.id)} />}
                <Hint label="Close this pane" shortcut="closePane">
                  <Button data-pane-button size="icon-xs" variant="ghost" aria-label="Close this pane" onClick={() => onClose(p.id)}>
                    <X />
                  </Button>
                </Hint>
              </div>
            )}
            {/* Which pane the keyboard and the sidebar act on, once there are several (and all of them show). */}
            {many && focused && !zoom && <div aria-hidden className="pointer-events-none absolute inset-0 z-20 ring-1 ring-ring/50 ring-inset" />}
          </section>
        );
      })}
      {!zoom &&
        splitRects(root).map(({ split, rect }) => (
          <Divider
            key={split.id}
            split={split}
            rect={rect}
            px={(split.dir === "row" ? rect.w * size.w : rect.h * size.h) || 0}
            grid={grid}
            onDrag={(ratio) => setDrag({ id: split.id, ratio })}
            onDone={(ratio) => {
              setDrag(null);
              onResize(split.id, ratio);
            }}
          />
        ))}
    </div>
  );
}

function PaneZoomScope({ zoomed, toggle, children }: { zoomed: boolean; toggle?: () => void; children: ReactNode }) {
  // Kept stable across renders, so the pane's contents (memoised by the app) don't re-render with the grid.
  const latest = useRef(toggle);
  useLayoutEffect(() => {
    latest.current = toggle;
  });
  const has = !!toggle;
  const value = useMemo(() => (has ? { zoomed, toggle: () => latest.current?.() } : null), [has, zoomed]);
  return <PaneZoom.Provider value={value}>{children}</PaneZoom.Provider>;
}

/** The expand button for a pane that draws its own header (terminal, diff, editor, UI): nothing when it's the only pane. */
export function PaneZoomButton({ className }: { className?: string }) {
  const zoom = useContext(PaneZoom);
  return zoom && <ZoomButton zoomed={zoom.zoomed} onClick={zoom.toggle} className={className} />;
}

/** Zoom a pane to fill the main area, or back to the split. */
function ZoomButton({ zoomed, onClick, className }: { zoomed: boolean; onClick: () => void; className?: string }) {
  const label = zoomed ? "Back to the split panes" : "Expand this pane";
  return (
    <Hint label={label} shortcut="zoomPane">
      <Button data-pane-button size="icon-xs" variant="ghost" aria-label={label} aria-pressed={zoomed} className={className} onClick={onClick}>
        {zoomed ? <Minimize2 /> : <Maximize2 />}
      </Button>
    </Hint>
  );
}

function Divider({
  split,
  rect,
  px,
  grid,
  onDrag,
  onDone,
}: {
  split: Split;
  /** The box the split divides. */
  rect: Rect;
  /** That box's length along the split, in pixels (0 before it's measured). */
  px: number;
  grid: React.RefObject<HTMLDivElement | null>;
  onDrag: (ratio: number) => void;
  onDone: (ratio: number) => void;
}) {
  const row = split.dir === "row";
  const [dragging, setDragging] = useState(false);
  const stop = useRef<(() => void) | null>(null);
  useEffect(() => () => stop.current?.(), []);
  const clamp = (r: number) => clampRatio(split, r, px, interfaceScale());

  const start = (e: PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const area = grid.current?.getBoundingClientRect();
    if (!area || px <= 0) return;
    const origin = row ? area.left + rect.x * area.width : area.top + rect.y * area.height;
    let ratio = split.ratio;
    // One resize a frame, however fast the pointer reports (120 Hz on ProMotion): each one lays out every pane.
    let frame = 0;
    const move = (ev: globalThis.PointerEvent) => {
      ratio = clamp(((row ? ev.clientX : ev.clientY) - origin) / px);
      frame ||= requestAnimationFrame(() => {
        frame = 0;
        onDrag(ratio);
      });
    };
    const up = () => {
      stop.current?.();
      onDone(ratio);
    };
    stop.current = () => {
      cancelAnimationFrame(frame);
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
      window.removeEventListener("pointercancel", up);
      stop.current = null;
      setDragging(false);
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    window.addEventListener("pointercancel", up);
    setDragging(true);
  };

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const step = e.shiftKey ? BIG_STEP : STEP;
    const keys: Record<string, number> = row
      ? { ArrowLeft: split.ratio - step, ArrowRight: split.ratio + step, Home: 0, End: 1 }
      : { ArrowUp: split.ratio - step, ArrowDown: split.ratio + step, Home: 0, End: 1 };
    if (!(e.key in keys) || e.metaKey || e.ctrlKey || e.altKey) return;
    e.preventDefault();
    onDone(clamp(keys[e.key]));
  };

  const at = row ? rect.x + rect.w * split.ratio : rect.y + rect.h * split.ratio;
  const style: CSSProperties = row
    ? { left: `${at * 100}%`, top: `${rect.y * 100}%`, height: `${rect.h * 100}%` }
    : { top: `${at * 100}%`, left: `${rect.x * 100}%`, width: `${rect.w * 100}%` };
  return (
    <>
      <div
        role="separator"
        aria-orientation={row ? "vertical" : "horizontal"}
        aria-label={row ? "Resize the panes side by side" : "Resize the panes above and below"}
        aria-valuenow={Math.round(split.ratio * 100)}
        aria-valuemin={Math.round(clamp(0) * 100)}
        aria-valuemax={Math.round(clamp(1) * 100)}
        tabIndex={0}
        data-dragging={dragging || undefined}
        title="Drag to resize · double-click to make them equal"
        className={cn(
          "group absolute z-30 flex touch-none items-center justify-center outline-none",
          row ? "w-[7px] -translate-x-1/2 cursor-col-resize" : "h-[7px] -translate-y-1/2 cursor-row-resize",
        )}
        style={style}
        onPointerDown={start}
        onKeyDown={onKeyDown}
        onDoubleClick={() => onDone(clamp(0.5))}
      >
        <div
          className={cn(
            "bg-border transition-colors group-hover:bg-ring group-focus-visible:bg-ring group-data-dragging:bg-ring",
            row ? "h-full w-px group-hover:w-0.5 group-data-dragging:w-0.5" : "h-px w-full group-hover:h-0.5 group-data-dragging:h-0.5",
          )}
        />
      </div>
      {/* While dragging, nothing underneath (a previewed page's frame) takes the pointer. */}
      {dragging && <div className={cn("fixed inset-0 z-50", row ? "cursor-col-resize" : "cursor-row-resize")} />}
    </>
  );
}
