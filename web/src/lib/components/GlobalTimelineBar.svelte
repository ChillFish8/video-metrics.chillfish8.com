<script lang="ts">
  import { formatFrameLabel, formatTimecode } from '../metricScale';
  import Button from '../ui/Button.svelte';

  interface Props {
    frameCount: number;
    frameOffset?: number;
    windowStart: number;
    windowEnd: number;
    fps?: number | null;
    onWindowChange: (startLocal: number, endLocal: number) => void;
    onResetWindow: () => void;
  }

  let {
    frameCount,
    frameOffset = 0,
    windowStart,
    windowEnd,
    fps = null,
    onWindowChange,
    onResetWindow,
  }: Props = $props();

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

  const timecodeRange = $derived.by(() => {
    if (fps == null || !Number.isFinite(fps) || fps <= 0) return null;
    return `${formatTimecode(displayStart / fps)} – ${formatTimecode(displayEnd / fps)}`;
  });

  let startDraft = $state('');
  let endDraft = $state('');
  let trackEl: HTMLDivElement | undefined = $state();

  let dragState: {
    pointerId: number;
    startClientX: number;
    originStart: number;
    span: number;
  } | null = null;

  $effect(() => {
    startDraft = String(displayStart);
  });

  $effect(() => {
    endDraft = String(displayEnd);
  });

  function commitStartDraft(): void {
    const parsed = Number.parseInt(String(startDraft).trim(), 10);
    if (!Number.isFinite(parsed)) {
      startDraft = String(displayStart);
      return;
    }

    const clampedDisplay = Math.max(displayMin, Math.min(displayMax, parsed));
    const nextStartLocal = clampedDisplay - frameOffset;
    const nextEndLocal = Math.max(nextStartLocal, clampedEnd);

    startDraft = String(frameOffset + nextStartLocal);
    endDraft = String(frameOffset + nextEndLocal);

    if (nextStartLocal !== clampedStart || nextEndLocal !== clampedEnd) {
      onWindowChange(nextStartLocal, nextEndLocal);
    }
  }

  function commitEndDraft(): void {
    const parsed = Number.parseInt(String(endDraft).trim(), 10);
    if (!Number.isFinite(parsed)) {
      endDraft = String(displayEnd);
      return;
    }

    const clampedDisplay = Math.max(displayMin, Math.min(displayMax, parsed));
    const nextEndLocal = clampedDisplay - frameOffset;
    const nextStartLocal = Math.min(clampedStart, nextEndLocal);

    startDraft = String(frameOffset + nextStartLocal);
    endDraft = String(frameOffset + nextEndLocal);

    if (nextStartLocal !== clampedStart || nextEndLocal !== clampedEnd) {
      onWindowChange(nextStartLocal, nextEndLocal);
    }
  }

  function handleStartKeydown(event: KeyboardEvent): void {
    if (event.key === 'Enter') {
      event.preventDefault();
      commitStartDraft();
    }
  }

  function handleEndKeydown(event: KeyboardEvent): void {
    if (event.key === 'Enter') {
      event.preventDefault();
      commitEndDraft();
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
  class="flex flex-wrap items-center gap-3 border-b border-rule bg-panel/80 px-4 py-1.5 text-xs"
>
  <div class="flex shrink-0 items-center gap-1.5">
    <span class="text-[11px] font-medium tracking-wide text-muted uppercase">Window</span>
    <input
      type="number"
      aria-label="Window start frame"
      data-window-start-input
      min={displayMin}
      max={displayMax}
      step={1}
      value={startDraft}
      oninput={(event) => (startDraft = event.currentTarget.value)}
      onchange={commitStartDraft}
      onblur={commitStartDraft}
      onkeydown={handleStartKeydown}
      class="h-6 w-20 rounded border border-rule-strong bg-well px-1.5 font-mono text-[11px] text-fg tabular-nums focus:border-accent focus:outline-none"
    />
    <span class="text-hint">–</span>
    <input
      type="number"
      aria-label="Window end frame"
      data-window-end-input
      min={displayMin}
      max={displayMax}
      step={1}
      value={endDraft}
      oninput={(event) => (endDraft = event.currentTarget.value)}
      onchange={commitEndDraft}
      onblur={commitEndDraft}
      onkeydown={handleEndKeydown}
      class="h-6 w-20 rounded border border-rule-strong bg-well px-1.5 font-mono text-[11px] text-fg tabular-nums focus:border-accent focus:outline-none"
    />
  </div>

  <div
    bind:this={trackEl}
    data-timeline-slider
    class="timeline-slider relative flex h-6 min-w-40 flex-1 items-center select-none"
  >
    <div class="h-1.5 w-full rounded-full bg-well ring-1 ring-rule-strong"></div>

    <div
      data-timeline-active-bar
      role="presentation"
      class="absolute h-2.5 rounded-full bg-white/25 transition-colors hover:bg-white/35 {isFullRange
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

  <div class="flex shrink-0 items-center gap-2.5">
    <div data-window-readout class="flex items-center gap-2 font-mono text-[11px] text-muted tabular-nums">
      <span>{selectedCount} / {frameCount}f</span>
      {#if timecodeRange !== null}
        <span class="text-hint">·</span>
        <span>{timecodeRange}</span>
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
    height: 6px;
    background: transparent;
    border: none;
  }

  .timeline-range::-moz-range-track {
    height: 6px;
    background: transparent;
    border: none;
  }

  .timeline-range::-webkit-slider-thumb {
    -webkit-appearance: none;
    appearance: none;
    pointer-events: auto;
    width: 12px;
    height: 12px;
    margin-top: -3px;
    border-radius: 9999px;
    background: var(--color-fg, #ededef);
    border: 2px solid var(--color-well, #08080a);
    box-shadow: 0 0 0 1px rgb(255 255 255 / 0.28);
    cursor: ew-resize;
  }

  .timeline-range::-moz-range-thumb {
    pointer-events: auto;
    width: 12px;
    height: 12px;
    border-radius: 9999px;
    background: var(--color-fg, #ededef);
    border: 2px solid var(--color-well, #08080a);
    box-shadow: 0 0 0 1px rgb(255 255 255 / 0.28);
    cursor: ew-resize;
  }

  .timeline-range:focus-visible::-webkit-slider-thumb {
    box-shadow: 0 0 0 2px var(--color-accent, #a78bfa);
  }

  .timeline-range:focus-visible::-moz-range-thumb {
    box-shadow: 0 0 0 2px var(--color-accent, #a78bfa);
  }
</style>
