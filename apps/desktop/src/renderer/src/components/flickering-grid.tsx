/**
 * Vendored from magicui's FlickeringGrid (MIT), adapted for this app: repo `cn`,
 * gray/low-opacity defaults, and a static single frame under prefers-reduced-motion.
 */

import { cn } from "@branchkit/ui/lib/utils";
import { type ComponentPropsWithoutRef, useCallback, useEffect, useMemo, useRef, useState } from "react";

interface FlickeringGridProps extends ComponentPropsWithoutRef<"div"> {
  color?: string;
  flickerChance?: number;
  gridGap?: number;
  height?: number;
  maxOpacity?: number;
  squareSize?: number;
  width?: number;
}

export function FlickeringGrid({
  squareSize = 4,
  gridGap = 6,
  flickerChance = 0.15,
  color = "var(--muted-foreground)",
  width,
  height,
  className,
  maxOpacity = 0.15,
  ...props
}: FlickeringGridProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const containerRef = useRef<HTMLDivElement>(null);
  // Cell opacities survive effect re-runs (paused toggles, resizes): squares are anchored
  // top-left, so carrying them over keeps the drawn pattern in place — regenerating them
  // re-rolls every pixel at once, which reads as the whole backdrop shifting.
  const gridRef = useRef<{ cols: number; rows: number; squares: Float32Array } | null>(null);
  const [isInView, setIsInView] = useState(false);
  const [canvasSize, setCanvasSize] = useState({ width: 0, height: 0 });

  // Resolve any CSS color to an `rgba(r, g, b,` prefix once via a 1px canvas.
  // var() references resolve against :root first — a detached canvas has no CSS scope.
  const memoizedColor = useMemo(() => {
    const canvas = document.createElement("canvas");

    canvas.width = 1;
    canvas.height = 1;
    const ctx = canvas.getContext("2d");

    if (!ctx) {
      return "rgba(255, 0, 0,";
    }

    const varName = /^var\((--[\w-]+)\)$/.exec(color)?.[1];

    ctx.fillStyle = varName ? getComputedStyle(document.documentElement).getPropertyValue(varName).trim() : color;
    ctx.fillRect(0, 0, 1, 1);
    const [r, g, b] = [...ctx.getImageData(0, 0, 1, 1).data];

    return `rgba(${r}, ${g}, ${b},`;
  }, [color]);

  const setupCanvas = useCallback(
    (canvas: HTMLCanvasElement, canvasWidth: number, canvasHeight: number) => {
      const dpr = window.devicePixelRatio || 1;

      canvas.width = canvasWidth * dpr;
      canvas.height = canvasHeight * dpr;
      canvas.style.width = `${canvasWidth}px`;
      canvas.style.height = `${canvasHeight}px`;
      const cols = Math.ceil(canvasWidth / (squareSize + gridGap));
      const rows = Math.ceil(canvasHeight / (squareSize + gridGap));

      const prev = gridRef.current;
      const squares = new Float32Array(cols * rows);

      for (let i = 0; i < cols; i++) {
        for (let j = 0; j < rows; j++) {
          squares[i * rows + j] = prev && i < prev.cols && j < prev.rows ? prev.squares[i * prev.rows + j] : Math.random() * maxOpacity;
        }
      }

      gridRef.current = { cols, rows, squares };

      return { cols, rows, squares, dpr };
    },
    [squareSize, gridGap, maxOpacity]
  );

  const updateSquares = useCallback(
    (squares: Float32Array, deltaTime: number) => {
      for (let i = 0; i < squares.length; i++) {
        if (Math.random() < flickerChance * deltaTime) {
          squares[i] = Math.random() * maxOpacity;
        }
      }
    },
    [flickerChance, maxOpacity]
  );

  const drawGrid = useCallback(
    (ctx: CanvasRenderingContext2D, grid: { cols: number; rows: number; squares: Float32Array; dpr: number }) => {
      ctx.clearRect(0, 0, ctx.canvas.width, ctx.canvas.height);

      for (let i = 0; i < grid.cols; i++) {
        for (let j = 0; j < grid.rows; j++) {
          const opacity = grid.squares[i * grid.rows + j];

          ctx.fillStyle = `${memoizedColor}${opacity})`;

          ctx.fillRect(
            i * (squareSize + gridGap) * grid.dpr,
            j * (squareSize + gridGap) * grid.dpr,
            squareSize * grid.dpr,
            squareSize * grid.dpr
          );
        }
      }
    },
    [memoizedColor, squareSize, gridGap]
  );

  useEffect(() => {
    const canvas = canvasRef.current;
    const container = containerRef.current;
    const ctx = canvas?.getContext("2d");

    if (!(canvas && container && ctx)) {
      return;
    }

    const staticFrame = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    let animationFrameId: number | null = null;
    let gridParams: ReturnType<typeof setupCanvas> | null = null;

    const updateCanvasSize = () => {
      const newWidth = width ?? container.clientWidth;
      const newHeight = height ?? container.clientHeight;

      setCanvasSize({ width: newWidth, height: newHeight });
      gridParams = setupCanvas(canvas, newWidth, newHeight);

      if (staticFrame) {
        drawGrid(ctx, gridParams);
      }
    };

    updateCanvasSize();

    let lastTime = 0;

    const animate = (time: number) => {
      if (!(isInView && gridParams)) {
        return;
      }

      const deltaTime = (time - lastTime) / 1000;

      lastTime = time;
      updateSquares(gridParams.squares, deltaTime);
      drawGrid(ctx, gridParams);
      animationFrameId = requestAnimationFrame(animate);
    };

    const resizeObserver = new ResizeObserver(updateCanvasSize);

    resizeObserver.observe(container);

    // Reduced motion: keep the static frame (redrawn on resize), skip the flicker loop.
    let intersectionObserver: IntersectionObserver | null = null;

    if (!staticFrame) {
      intersectionObserver = new IntersectionObserver(([entry]) => setIsInView(entry.isIntersecting), { threshold: 0 });
      intersectionObserver.observe(canvas);

      if (isInView) {
        animationFrameId = requestAnimationFrame(animate);
      }
    }

    return () => {
      if (animationFrameId !== null) {
        cancelAnimationFrame(animationFrameId);
      }

      resizeObserver.disconnect();
      intersectionObserver?.disconnect();
    };
  }, [setupCanvas, updateSquares, drawGrid, width, height, isInView]);

  return (
    <div className={cn("h-full w-full", className)} ref={containerRef} {...props}>
      <canvas className="pointer-events-none" ref={canvasRef} style={{ width: canvasSize.width, height: canvasSize.height }} />
    </div>
  );
}
