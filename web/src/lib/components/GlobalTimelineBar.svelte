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
    onWindowChange: (startLocal: number, endLocal: number) => void;
    onResetWindow?: () => void;
  }

  let {
    frameCount,
    frameOffset = 0,
    windowStart,
    windowEnd,
    fps = null,
    highlightRanges = [],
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

  let trackEl: HTMLDivElement | undefined = $state();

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
