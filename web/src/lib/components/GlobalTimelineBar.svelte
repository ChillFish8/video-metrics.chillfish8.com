<script lang="ts">
  import {
    defaultHighlightColor,
    formatDurationShort,
    formatFrameLabel,
    formatTimecode,
    hexToRgba,
    parseWindowInput,
    type TimelineInputMode,
  } from '../metricScale';
  import type { HighlightRange } from '../types';
  import Button from '../ui/Button.svelte';

  interface Props {
    frameCount: number;
    frameOffset?: number;
    windowStart: number;
    windowEnd: number;
    fps?: number | null;
    highlightRanges?: readonly HighlightRange[];
    onWindowChange: (startLocal: number, endLocal: number) => void;
    onResetWindow: () => void;
  }

  let {
    frameCount,
    frameOffset = 0,
    windowStart,
    windowEnd,
    fps = null,
    highlightRanges = [],
    onWindowChange,
    onResetWindow,
  }: Props = $props();

  let inputMode = $state<TimelineInputMode>('frame');

  const hasFps = $derived(fps != null && Number.isFinite(fps) && fps > 0);
  const effectiveInputMode = $derived<TimelineInputMode>(hasFps ? inputMode : 'frame');

  const maxLocalFrame = $derived(Math.max(frameCount - 1, 0));
  const clampedStart = $derived(Math.max(0, Math.min(maxLocalFrame, Math.floor(windowStart))));
  const clampedEnd = $derived(Math.max(clampedStart, Math.min(maxLocalFrame, Math.ceil(windowEnd))));
  const displayStart = $derived(frameOffset + clampedStart);
  const displayEnd = $derived(frameOffset + clampedEnd);
  const displayMin = $derived(frameOffset);
  const displayMax = $derived(frameOffset + maxLocalFrame);
  const selectedCount = $derived(frameCount > 0 ? clampedEnd - clampedStart + 1 : 0);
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

      bands.push({
        key: range.id ?? `hl-${index}-${bandStart}-${bandEnd}`,
        index,
        leftPct: bandLeftPct,
        widthPct: Math.max(bandRightPct - bandLeftPct, 0.5),
        fillColor: hexToRgba(color, 0.28),
        borderColor: hexToRgba(color, 0.8),
        title: `Highlight F${bandStart}–F${bandEnd}`,
      });
    }

    return bands;
  });

  const timecodeReadout = $derived.by(() => {
    if (!hasFps || fps == null) return null;
    const startTc = formatTimecode(displayStart / fps);
    const endTc = formatTimecode(displayEnd / fps);
    const duration = formatDurationShort(selectedCount / fps);
    return `${startTc} – ${endTc} (${duration})`;
  });

  const inputTooltip = $derived(hasFps ? 'Frame number or timestamp (MM:SS.mmm, HH:MM:SS.mmm, 83.5s)' : 'Frame number');

  let startDraft = $state('');
  let endDraft = $state('');
  let trackEl: HTMLDivElement | undefined = $state();
  let startInputEl: HTMLInputElement | undefined = $state();
  let endInputEl: HTMLInputElement | undefined = $state();

  let skipNextStartBlur = false;
  let skipNextEndBlur = false;

  let dragState: {
    pointerId: number;
    startClientX: number;
    originStart: number;
    span: number;
  } | null = null;

  function formatBoundValue(displayFrame: number): string {
    if (effectiveInputMode === 'time' && hasFps && fps != null) {
      return formatTimecode(displayFrame / fps);
    }
    return String(displayFrame);
  }

  function syncStartDraft(value: string): void {
    startDraft = value;
    if (startInputEl != null && startInputEl.value !== value) {
      startInputEl.value = value;
    }
  }

  function syncEndDraft(value: string): void {
    endDraft = value;
    if (endInputEl != null && endInputEl.value !== value) {
      endInputEl.value = value;
    }
  }

  $effect(() => {
    void effectiveInputMode;
    void fps;
    syncStartDraft(formatBoundValue(displayStart));
  });

  $effect(() => {
    void effectiveInputMode;
    void fps;
    syncEndDraft(formatBoundValue(displayEnd));
  });

  function commitStartDraft(): void {
    const parsed = parseWindowInput(startDraft, {
      mode: effectiveInputMode,
      fps: hasFps ? fps : null,
    });
    if (parsed === null) {
      syncStartDraft(formatBoundValue(displayStart));
      return;
    }

    const clampedDisplay = Math.max(displayMin, Math.min(displayMax, parsed));
    const nextStartLocal = clampedDisplay - frameOffset;
    const nextEndLocal = Math.max(nextStartLocal, clampedEnd);

    syncStartDraft(formatBoundValue(frameOffset + nextStartLocal));
    syncEndDraft(formatBoundValue(frameOffset + nextEndLocal));

    if (nextStartLocal !== clampedStart || nextEndLocal !== clampedEnd) {
      onWindowChange(nextStartLocal, nextEndLocal);
    }
  }

  function commitEndDraft(): void {
    const parsed = parseWindowInput(endDraft, {
      mode: effectiveInputMode,
      fps: hasFps ? fps : null,
    });
    if (parsed === null) {
      syncEndDraft(formatBoundValue(displayEnd));
      return;
    }

    const clampedDisplay = Math.max(displayMin, Math.min(displayMax, parsed));
    const nextEndLocal = clampedDisplay - frameOffset;
    const nextStartLocal = Math.min(clampedStart, nextEndLocal);

    syncStartDraft(formatBoundValue(frameOffset + nextStartLocal));
    syncEndDraft(formatBoundValue(frameOffset + nextEndLocal));

    if (nextStartLocal !== clampedStart || nextEndLocal !== clampedEnd) {
      onWindowChange(nextStartLocal, nextEndLocal);
    }
  }

  function handleStartInput(event: Event): void {
    skipNextStartBlur = false;
    startDraft = (event.currentTarget as HTMLInputElement).value;
  }

  function handleEndInput(event: Event): void {
    skipNextEndBlur = false;
    endDraft = (event.currentTarget as HTMLInputElement).value;
  }

  function handleStartChange(): void {
    if (skipNextStartBlur) return;
    commitStartDraft();
  }

  function handleEndChange(): void {
    if (skipNextEndBlur) return;
    commitEndDraft();
  }

  function handleStartBlur(): void {
    if (skipNextStartBlur) {
      skipNextStartBlur = false;
      return;
    }
    commitStartDraft();
  }

  function handleEndBlur(): void {
    if (skipNextEndBlur) {
      skipNextEndBlur = false;
      return;
    }
    commitEndDraft();
  }

  function handleStartKeydown(event: KeyboardEvent): void {
    if (event.key === 'Enter') {
      event.preventDefault();
      commitStartDraft();
      return;
    }

    if (event.key === 'Escape') {
      event.preventDefault();
      skipNextStartBlur = true;
      syncStartDraft(formatBoundValue(displayStart));
      (event.currentTarget as HTMLInputElement).blur();
    }
  }

  function handleEndKeydown(event: KeyboardEvent): void {
    if (event.key === 'Enter') {
      event.preventDefault();
      commitEndDraft();
      return;
    }

    if (event.key === 'Escape') {
      event.preventDefault();
      skipNextEndBlur = true;
      syncEndDraft(formatBoundValue(displayEnd));
      (event.currentTarget as HTMLInputElement).blur();
    }
  }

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

<div
  data-global-timeline
  class="flex shrink-0 flex-wrap items-center gap-3 border-b border-rule bg-panel/90 px-4 py-1.5 text-xs"
>
  <div class="flex shrink-0 items-center gap-1.5">
    <span class="text-[11px] font-medium tracking-wide text-muted uppercase">Window</span>

    {#if hasFps}
      <div
        data-timeline-input-mode
        role="group"
        aria-label="Timeline input mode"
        class="inline-flex items-center rounded border border-rule bg-well p-0.5 text-[10px]"
      >
        <button
          type="button"
          data-input-mode="frame"
          aria-pressed={effectiveInputMode === 'frame'}
          onclick={() => (inputMode = 'frame')}
          class="rounded-sm border px-1.5 py-0.5 leading-none transition-colors {effectiveInputMode === 'frame'
            ? 'border-rule-strong bg-raised text-fg'
            : 'border-transparent text-muted hover:text-fg'}"
        >
          Frame
        </button>
        <button
          type="button"
          data-input-mode="time"
          aria-pressed={effectiveInputMode === 'time'}
          onclick={() => (inputMode = 'time')}
          class="rounded-sm border px-1.5 py-0.5 leading-none transition-colors {effectiveInputMode === 'time'
            ? 'border-rule-strong bg-raised text-fg'
            : 'border-transparent text-muted hover:text-fg'}"
        >
          Time
        </button>
      </div>
    {/if}

    <input
      bind:this={startInputEl}
      type="text"
      inputmode="decimal"
      spellcheck={false}
      aria-label="Window start frame"
      title={inputTooltip}
      data-window-start-input
      min={displayMin}
      max={displayMax}
      value={startDraft}
      onfocus={() => (skipNextStartBlur = false)}
      oninput={handleStartInput}
      onchange={handleStartChange}
      onblur={handleStartBlur}
      onkeydown={handleStartKeydown}
      class="h-6 rounded border border-rule-strong bg-well px-1.5 font-data text-[11px] text-fg focus:border-accent focus:outline-none {effectiveInputMode ===
      'time'
        ? 'w-26'
        : 'w-20'}"
    />
    <span class="text-hint">–</span>
    <input
      bind:this={endInputEl}
      type="text"
      inputmode="decimal"
      spellcheck={false}
      aria-label="Window end frame"
      title={inputTooltip}
      data-window-end-input
      min={displayMin}
      max={displayMax}
      value={endDraft}
      onfocus={() => (skipNextEndBlur = false)}
      oninput={handleEndInput}
      onchange={handleEndChange}
      onblur={handleEndBlur}
      onkeydown={handleEndKeydown}
      class="h-6 rounded border border-rule-strong bg-well px-1.5 font-data text-[11px] text-fg focus:border-accent focus:outline-none {effectiveInputMode ===
      'time'
        ? 'w-26'
        : 'w-20'}"
    />
  </div>

  <div class="flex min-w-44 flex-1 flex-col gap-0.5 select-none">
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

  <div class="flex shrink-0 items-center gap-2.5">
    <div data-window-readout class="flex items-center gap-2 font-data text-[11px] text-muted">
      <span>{selectedCount} / {frameCount}f</span>
      {#if timecodeReadout !== null}
        <span class="text-hint">·</span>
        <span>{timecodeReadout}</span>
      {/if}
    </div>

    <Button
      variant="ghost"
      size="sm"
      data-window-reset
      disabled={isFullRange}
      onclick={onResetWindow}
      class="h-6 px-2 text-[11px]"
    >
      Reset
    </Button>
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
