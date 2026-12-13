<script lang="ts">
  import { defaultHighlightColor, formatFrameLabel, formatTimecode, hexToRgba } from '../metricScale';
  import type { HighlightRange } from '../types';

  interface Props {
    frameCount: number;
    frameOffset?: number;
    windowStart: number;
    windowEnd: number;
    fps?: number | null;
    highlightRanges?: readonly HighlightRange[];
    previewValues?: Float64Array | null;
    previewInvertY?: boolean;
    onWindowChange: (startLocal: number, endLocal: number) => void;
    onResetWindow?: () => void;
  }

  const SPARKLINE_MAX_POINTS = 240;
  const SPARKLINE_WIDTH = 240;
  const SPARKLINE_HEIGHT = 24;
  const SPARKLINE_PAD_Y = 2;

  let {
    frameCount,
    frameOffset = 0,
    windowStart,
    windowEnd,
    fps = null,
    highlightRanges = [],
    previewValues = null,
    previewInvertY = false,
    onWindowChange,
    onResetWindow: _onResetWindow,
  }: Props = $props();

  const hasFps = $derived(fps != null && Number.isFinite(fps) && fps > 0);
  const maxLocalFrame = $derived(Math.max(frameCount - 1, 0));
  const clampedStart = $derived(Math.max(0, Math.min(maxLocalFrame, Math.floor(windowStart))));
  const clampedEnd = $derived(Math.max(clampedStart, Math.min(maxLocalFrame, Math.ceil(windowEnd))));
  const displayStart = $derived(frameOffset + clampedStart);
  const displayEnd = $derived(frameOffset + clampedEnd);
  const displayMin = $derived(frameOffset);
  const displayMax = $derived(frameOffset + maxLocalFrame);
  const isFullRange = $derived(clampedStart === 0 && clampedEnd === maxLocalFrame);

  const leftPct = $derived(maxLocalFrame > 0 ? (clampedStart / maxLocalFrame) * 100 : 0);
  const rightPct = $derived(maxLocalFrame > 0 ? (clampedEnd / maxLocalFrame) * 100 : 100);
  const startThumbOnTop = $derived(clampedStart >= maxLocalFrame || (clampedStart >= clampedEnd && clampedStart > 0));

  const timelineTicks = $derived.by(() => {
    const fractions = [0, 0.25, 0.5, 0.75, 1];
    return fractions.map((fraction) => {
      const displayFrame = Math.round(displayMin + fraction * maxLocalFrame);
      const timeLabel = hasFps && fps != null ? formatTimecode(displayFrame / fps) : null;
      return {
        fraction,
        pct: fraction * 100,
        frameLabel: String(displayFrame),
        timeLabel,
      };
    });
  });

  const highlightBands = $derived.by(() => {
    if (frameCount <= 0 || highlightRanges.length === 0) {
      return [];
    }

    const bands: Array<{
      key: string;
      index: number;
      leftPct: number;
      widthPct: number;
      fillColor: string;
      borderColor: string;
      title: string;
    }> = [];

    for (let index = 0; index < highlightRanges.length; index++) {
      const range = highlightRanges[index];
      if (!Number.isFinite(range.start) || !Number.isFinite(range.end)) continue;

      const rawStart = Math.round(Math.min(range.start, range.end));
      const rawEnd = Math.round(Math.max(range.start, range.end));
      if (rawEnd < displayMin || rawStart > displayMax) continue;

      const bandStart = Math.max(displayMin, rawStart);
      const bandEnd = Math.min(displayMax, rawEnd);
      const bandLeftPct = maxLocalFrame > 0 ? ((bandStart - displayMin) / maxLocalFrame) * 100 : 0;
      const bandRightPct = maxLocalFrame > 0 ? ((bandEnd - displayMin) / maxLocalFrame) * 100 : 100;
      const color = range.color?.trim() || defaultHighlightColor(index);
      const customLabel = range.label?.trim();
      const rangeText = `F${bandStart}–F${bandEnd}`;
      const title = customLabel && customLabel.length > 0 ? `${customLabel} (${rangeText})` : `Highlight ${rangeText}`;

      bands.push({
        key: range.id ?? `hl-${index}-${bandStart}-${bandEnd}`,
        index,
        leftPct: bandLeftPct,
        widthPct: Math.max(bandRightPct - bandLeftPct, 0.5),
        fillColor: hexToRgba(color, 0.28),
        borderColor: hexToRgba(color, 0.8),
        title,
      });
    }

    return bands;
  });

  const sparklineGeometry = $derived.by((): { linePoints: string; areaPoints: string } | null => {
    if (previewValues == null || previewValues.length === 0) {
      return null;
    }

    const totalLength = previewValues.length;
    const bucketCount = Math.min(SPARKLINE_MAX_POINTS, totalLength);
    const sampled: Array<{ index: number; value: number }> = [];
    let minVal = Number.POSITIVE_INFINITY;
    let maxVal = Number.NEGATIVE_INFINITY;

    for (let bucket = 0; bucket < bucketCount; bucket += 1) {
      const start = Math.floor((bucket * totalLength) / bucketCount);
      const end = Math.max(start + 1, Math.floor(((bucket + 1) * totalLength) / bucketCount));
      let sum = 0;
      let count = 0;

      for (let frame = start; frame < end && frame < totalLength; frame += 1) {
        const value = previewValues[frame];
        if (Number.isFinite(value)) {
          sum += value;
          count += 1;
        }
      }

      if (count > 0) {
        const avg = sum / count;
        sampled.push({ index: bucket, value: avg });
        if (avg < minVal) minVal = avg;
        if (avg > maxVal) maxVal = avg;
      }
    }

    if (sampled.length < 2) {
      return null;
    }

    const span = maxVal - minVal;
    const usableHeight = SPARKLINE_HEIGHT - SPARKLINE_PAD_Y * 2;
    const coords = sampled.map((entry) => {
      const x = bucketCount > 1 ? (entry.index / (bucketCount - 1)) * SPARKLINE_WIDTH : SPARKLINE_WIDTH / 2;
      const norm = span > 0 ? (entry.value - minVal) / span : 0.5;
      const y = previewInvertY
        ? SPARKLINE_PAD_Y + norm * usableHeight
        : SPARKLINE_HEIGHT - SPARKLINE_PAD_Y - norm * usableHeight;
      return `${x.toFixed(1)},${y.toFixed(1)}`;
    });

    const firstX = coords[0].split(',')[0];
    const lastX = coords[coords.length - 1].split(',')[0];
    const linePoints = coords.join(' ');
    const areaPoints = `${firstX},${SPARKLINE_HEIGHT} ${linePoints} ${lastX},${SPARKLINE_HEIGHT}`;

    return { linePoints, areaPoints };
  });

  let trackEl: HTMLDivElement | undefined = $state();

  $effect(() => {
    const el = trackEl;
    if (el == null) return;

    const handleWheel = (event: WheelEvent) => {
      if (maxLocalFrame <= 0 || event.deltaY === 0) return;

      event.preventDefault();

      const curStart = clampedStart;
      const curEnd = clampedEnd;
      const curSpan = Math.max(curEnd - curStart, 1);

      const rect = el.getBoundingClientRect();
      const cursorRatio = rect.width > 0 ? Math.max(0, Math.min(1, (event.clientX - rect.left) / rect.width)) : 0.5;
      const cursorFrame = cursorRatio * maxLocalFrame;
      const localAnchor = Math.max(curStart, Math.min(curEnd, cursorFrame));
      const anchorRatio = (localAnchor - curStart) / curSpan;

      const zoomIn = event.deltaY < 0;
      const factor = zoomIn ? 0.8 : 1.25;
      let nextSpan = Math.max(1, Math.min(maxLocalFrame, Math.round(curSpan * factor)));
      if (zoomIn && nextSpan === curSpan && curSpan > 1) {
        nextSpan = curSpan - 1;
      } else if (!zoomIn && nextSpan === curSpan && curSpan < maxLocalFrame) {
        nextSpan = curSpan + 1;
      }

      let nextStart = Math.round(localAnchor - anchorRatio * nextSpan);
      let nextEnd = nextStart + nextSpan;

      if (nextStart < 0) {
        nextStart = 0;
        nextEnd = Math.min(maxLocalFrame, nextSpan);
      } else if (nextEnd > maxLocalFrame) {
        nextEnd = maxLocalFrame;
        nextStart = Math.max(0, maxLocalFrame - nextSpan);
      }

      if (nextStart !== curStart || nextEnd !== curEnd) {
        onWindowChange(nextStart, nextEnd);
      }
    };

    el.addEventListener('wheel', handleWheel, { passive: false });
    return () => {
      el.removeEventListener('wheel', handleWheel);
    };
  });

  let dragState: {
    pointerId: number;
    startClientX: number;
    originStart: number;
    span: number;
  } | null = null;

  function handleStartRangeInput(event: Event): void {
    const target = event.currentTarget as HTMLInputElement;
    const raw = Math.round(Number(target.value));
    if (!Number.isFinite(raw)) return;

    const nextStart = Math.max(0, Math.min(clampedEnd, raw));
    if (nextStart !== clampedStart) {
      onWindowChange(nextStart, clampedEnd);
    }
  }

  function handleEndRangeInput(event: Event): void {
    const target = event.currentTarget as HTMLInputElement;
    const raw = Math.round(Number(target.value));
    if (!Number.isFinite(raw)) return;

    const nextEnd = Math.max(clampedStart, Math.min(maxLocalFrame, raw));
    if (nextEnd !== clampedEnd) {
      onWindowChange(clampedStart, nextEnd);
    }
  }

  function handleBarPointerDown(event: PointerEvent): void {
    if (maxLocalFrame <= 0 || isFullRange) return;
    const target = event.currentTarget as HTMLElement;
    dragState = {
      pointerId: event.pointerId,
      startClientX: event.clientX,
      originStart: clampedStart,
      span: clampedEnd - clampedStart,
    };
    if (typeof target.setPointerCapture === 'function') {
      target.setPointerCapture(event.pointerId);
    }
  }

  function handleBarPointerMove(event: PointerEvent): void {
    if (dragState == null || dragState.pointerId !== event.pointerId || trackEl == null || maxLocalFrame <= 0) {
      return;
    }

    const trackWidth = trackEl.getBoundingClientRect().width;
    if (trackWidth <= 0) return;

    const deltaFrames = Math.round(((event.clientX - dragState.startClientX) / trackWidth) * maxLocalFrame);
    const maxStart = Math.max(0, maxLocalFrame - dragState.span);
    const nextStart = Math.max(0, Math.min(maxStart, dragState.originStart + deltaFrames));
    const nextEnd = nextStart + dragState.span;

    if (nextStart !== clampedStart || nextEnd !== clampedEnd) {
      onWindowChange(nextStart, nextEnd);
    }
  }

  function handleBarPointerEnd(event: PointerEvent): void {
    if (dragState == null || dragState.pointerId !== event.pointerId) return;
    const target = event.currentTarget as HTMLElement;
    if (typeof target.releasePointerCapture === 'function' && target.hasPointerCapture?.(event.pointerId)) {
      target.releasePointerCapture(event.pointerId);
    }
    dragState = null;
  }
</script>

<div data-global-timeline class="flex shrink-0 items-center border-b border-rule bg-panel/90 px-4 py-1.5 text-xs">
  <div class="flex min-w-0 flex-1 flex-col gap-0.5 select-none">
    {#if hasFps}
      <div data-timeline-ticks-top class="relative h-3 w-full font-data text-[9px] leading-none text-hint/80">
        {#each timelineTicks as tick (tick.fraction)}
          <span
            class="pointer-events-none absolute top-0 whitespace-nowrap {tick.fraction === 0
              ? 'left-0'
              : tick.fraction === 1
                ? 'right-0'
                : '-translate-x-1/2'}"
            style:left={tick.fraction > 0 && tick.fraction < 1 ? `${tick.pct}%` : undefined}
          >
            {tick.frameLabel}
          </span>
        {/each}
      </div>
    {/if}

    <div
      bind:this={trackEl}
      data-timeline-slider
      data-timeline-well
      class="timeline-slider relative flex h-6 w-full items-center rounded-[4px] border border-rule-strong bg-well select-none"
    >
      <div class="pointer-events-none absolute inset-y-1 left-1/4 w-px bg-white/[0.06]"></div>
      <div class="pointer-events-none absolute inset-y-1 left-1/2 w-px bg-white/[0.06]"></div>
      <div class="pointer-events-none absolute inset-y-1 left-3/4 w-px bg-white/[0.06]"></div>

      {#if sparklineGeometry !== null}
        <svg
          data-timeline-sparkline
          viewBox="0 0 {SPARKLINE_WIDTH} {SPARKLINE_HEIGHT}"
          preserveAspectRatio="none"
          aria-hidden="true"
          class="pointer-events-none absolute inset-0 h-full w-full overflow-hidden rounded-[3px]"
        >
          <polygon points={sparklineGeometry.areaPoints} fill="rgba(167, 139, 250, 0.12)" />
          <polyline
            points={sparklineGeometry.linePoints}
            fill="none"
            stroke="rgba(167, 139, 250, 0.36)"
            stroke-width="1"
            vector-effect="non-scaling-stroke"
          />
        </svg>
      {/if}

      {#each highlightBands as band (band.key)}
        <div
          data-timeline-highlight-band={band.index}
          title={band.title}
          class="pointer-events-none absolute inset-y-0 border-x"
          style:left="{band.leftPct}%"
          style:width="{band.widthPct}%"
          style:background-color={band.fillColor}
          style:border-color={band.borderColor}
        ></div>
      {/each}

      <div
        data-timeline-active-bar
        role="presentation"
        class="absolute inset-y-0 border-x border-y border-x-accent/70 border-y-accent/45 bg-accent/[0.14] transition-colors hover:bg-accent/[0.22] {isFullRange
          ? 'cursor-default'
          : 'cursor-grab active:cursor-grabbing'}"
        style:left="{leftPct}%"
        style:width="{Math.max(rightPct - leftPct, 0)}%"
        onpointerdown={handleBarPointerDown}
        onpointermove={handleBarPointerMove}
        onpointerup={handleBarPointerEnd}
        onpointercancel={handleBarPointerEnd}
      ></div>

      <input
        type="range"
        data-window-start-slider
        aria-label="Start frame slider"
        aria-valuetext={formatFrameLabel(displayStart, fps)}
        min={0}
        max={maxLocalFrame}
        step={1}
        value={clampedStart}
        oninput={handleStartRangeInput}
        class="timeline-range"
        style:z-index={startThumbOnTop ? 4 : 2}
      />

      <input
        type="range"
        data-window-end-slider
        aria-label="End frame slider"
        aria-valuetext={formatFrameLabel(displayEnd, fps)}
        min={0}
        max={maxLocalFrame}
        step={1}
        value={clampedEnd}
        oninput={handleEndRangeInput}
        class="timeline-range"
        style:z-index={startThumbOnTop ? 2 : 3}
      />
    </div>

    <div data-timeline-ticks-bottom class="relative h-3 w-full font-data text-[9px] leading-none text-hint/80">
      {#each timelineTicks as tick (tick.fraction)}
        <span
          class="pointer-events-none absolute top-0 whitespace-nowrap {tick.fraction === 0
            ? 'left-0'
            : tick.fraction === 1
              ? 'right-0'
              : '-translate-x-1/2'}"
          style:left={tick.fraction > 0 && tick.fraction < 1 ? `${tick.pct}%` : undefined}
        >
          {hasFps && tick.timeLabel !== null ? tick.timeLabel : tick.frameLabel}
        </span>
      {/each}
    </div>
  </div>
</div>

<style>
  .timeline-range {
    position: absolute;
    inset: 0;
    width: 100%;
    height: 100%;
    margin: 0;
    background: transparent;
    appearance: none;
    -webkit-appearance: none;
    pointer-events: none;
  }

  .timeline-range:focus {
    outline: none;
  }

  .timeline-range::-webkit-slider-runnable-track {
    height: 22px;
    background: transparent;
    border: none;
  }

  .timeline-range::-moz-range-track {
    height: 22px;
    background: transparent;
    border: none;
  }

  .timeline-range::-webkit-slider-thumb {
    -webkit-appearance: none;
    appearance: none;
    pointer-events: auto;
    width: 7px;
    height: 22px;
    margin-top: 0;
    border-radius: 2px;
    background: var(--color-accent, #a78bfa);
    border: 1px solid var(--color-well, #08080a);
    box-shadow: 0 0 0 1px rgb(167 139 250 / 0.45);
    cursor: ew-resize;
  }

  .timeline-range::-moz-range-thumb {
    pointer-events: auto;
    width: 7px;
    height: 22px;
    border-radius: 2px;
    background: var(--color-accent, #a78bfa);
    border: 1px solid var(--color-well, #08080a);
    box-shadow: 0 0 0 1px rgb(167 139 250 / 0.45);
    cursor: ew-resize;
  }

  .timeline-range:hover::-webkit-slider-thumb {
    background: var(--color-accent-strong, #c4b5fd);
  }

  .timeline-range:hover::-moz-range-thumb {
    background: var(--color-accent-strong, #c4b5fd);
  }

  .timeline-range:focus-visible::-webkit-slider-thumb {
    box-shadow: 0 0 0 2px var(--color-accent-strong, #c4b5fd);
  }

  .timeline-range:focus-visible::-moz-range-thumb {
    box-shadow: 0 0 0 2px var(--color-accent-strong, #c4b5fd);
  }
</style>
