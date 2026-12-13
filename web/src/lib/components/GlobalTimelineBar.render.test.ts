// @vitest-environment jsdom
import { flushSync, mount, unmount, type Component } from 'svelte';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { formatFrameLabel, formatTimecode } from '../metricScale';
import { highlightColorFromHue } from '../oklchColor';
import GlobalTimelineBar from './GlobalTimelineBar.svelte';
import HighlightsPopover from './HighlightsPopover.svelte';

const mounted: Array<Record<string, unknown>> = [];

function render<Props extends Record<string, unknown>>(ComponentType: Component<Props>, props: Props): HTMLElement {
  const target = document.createElement('div');
  document.body.appendChild(target);
  const instance = mount(ComponentType, { target, props });
  mounted.push(instance);
  flushSync();
  return target;
}

afterEach(() => {
  while (mounted.length > 0) {
    const instance = mounted.pop();
    if (instance) {
      unmount(instance);
    }
  }
  document.body.innerHTML = '';
  vi.restoreAllMocks();
});

describe('GlobalTimelineBar', () => {
  it('omits the legacy window inputs, readout, and reset button so the track spans cleanly full-width', () => {
    const container = render(GlobalTimelineBar, {
      frameCount: 200,
      frameOffset: 500,
      windowStart: 10,
      windowEnd: 59,
      fps: 24,
      onWindowChange: vi.fn(),
    });

    expect(container.querySelector('[data-window-start-input]')).toBeNull();
    expect(container.querySelector('[data-window-end-input]')).toBeNull();
    expect(container.querySelector('[data-window-reset]')).toBeNull();
    expect(container.querySelector('[data-window-readout]')).toBeNull();
    expect(container.querySelector('[data-timeline-input-mode]')).toBeNull();

    const startSlider = container.querySelector('[data-window-start-slider]') as HTMLInputElement;
    const endSlider = container.querySelector('[data-window-end-slider]') as HTMLInputElement;
    expect(startSlider).not.toBeNull();
    expect(endSlider).not.toBeNull();
    expect(startSlider.getAttribute('aria-valuetext')).toBe(formatFrameLabel(510, 24));
    expect(endSlider.getAttribute('aria-valuetext')).toBe(formatFrameLabel(559, 24));
  });

  it('emits clamped local indices when start/end range sliders move', () => {
    const onWindowChange = vi.fn();

    const container = render(GlobalTimelineBar, {
      frameCount: 200,
      frameOffset: 500,
      windowStart: 10,
      windowEnd: 150,
      fps: null,
      onWindowChange,
    });

    const startSlider = container.querySelector('[data-window-start-slider]') as HTMLInputElement;
    const endSlider = container.querySelector('[data-window-end-slider]') as HTMLInputElement;

    startSlider.value = '40';
    startSlider.dispatchEvent(new Event('input', { bubbles: true }));
    expect(onWindowChange).toHaveBeenLastCalledWith(40, 150);

    endSlider.value = '120';
    endSlider.dispatchEvent(new Event('input', { bubbles: true }));
    expect(onWindowChange).toHaveBeenLastCalledWith(10, 120);
  });

  it('renders the recessed well and violet selection styling', () => {
    const container = render(GlobalTimelineBar, {
      frameCount: 200,
      frameOffset: 500,
      windowStart: 20,
      windowEnd: 120,
      fps: 24,
      onWindowChange: vi.fn(),
    });

    const well = container.querySelector('[data-timeline-well]') as HTMLElement;
    const activeBar = container.querySelector('[data-timeline-active-bar]') as HTMLElement;

    expect(well).not.toBeNull();
    expect(well.className).toContain('bg-well');
    expect(well.className).toContain('border-rule-strong');
    expect(activeBar).not.toBeNull();
    expect(activeBar.className).toContain('bg-accent/[0.14]');
    expect(activeBar.className).toContain('border-x-accent/70');
  });

  it('renders highlight bands with labels on the track and places ticks outside the bar', () => {
    const noFpsContainer = render(GlobalTimelineBar, {
      frameCount: 200,
      frameOffset: 500,
      windowStart: 0,
      windowEnd: 199,
      fps: null,
      highlightRanges: [
        { id: 'hl-1', start: 520, end: 560, label: 'Intro', color: '#fbbf24' },
        { id: 'hl-2', start: 600, end: 640, color: '#60a5fa' },
      ],
      onWindowChange: vi.fn(),
    });

    const bands = noFpsContainer.querySelectorAll('[data-timeline-highlight-band]');
    expect(bands).toHaveLength(2);
    expect(bands[0]?.getAttribute('title')).toBe('Intro (F520–F560)');
    expect(bands[1]?.getAttribute('title')).toBe('Highlight F600–F640');
    expect(noFpsContainer.querySelector('[data-timeline-ticks-top]')).toBeNull();

    const bottomTicksNoFps = noFpsContainer.querySelector('[data-timeline-ticks-bottom]');
    expect(bottomTicksNoFps?.textContent).toContain('500');
    expect(bottomTicksNoFps?.textContent).toContain('699');
    const wellNoFps = noFpsContainer.querySelector('[data-timeline-well]');
    expect(wellNoFps?.textContent?.trim()).toBe('');

    const fpsContainer = render(GlobalTimelineBar, {
      frameCount: 200,
      frameOffset: 500,
      windowStart: 0,
      windowEnd: 199,
      fps: 24,
      highlightRanges: [{ id: 'hl-1', start: 520, end: 560, color: '#34d399' }],
      onWindowChange: vi.fn(),
    });

    const topTicks = fpsContainer.querySelector('[data-timeline-ticks-top]');
    const bottomTicks = fpsContainer.querySelector('[data-timeline-ticks-bottom]');
    expect(topTicks?.textContent).toContain('500');
    expect(topTicks?.textContent).toContain('699');
    expect(bottomTicks?.textContent).toContain(formatTimecode(500 / 24));
    expect(bottomTicks?.textContent).toContain(formatTimecode(699 / 24));
    expect(fpsContainer.querySelector('[data-timeline-well]')?.textContent?.trim()).toBe('');
  });

  it('zooms the window around the cursor X position on scroll wheel', () => {
    const onWindowChange = vi.fn();
    const container = render(GlobalTimelineBar, {
      frameCount: 1001,
      frameOffset: 0,
      windowStart: 0,
      windowEnd: 1000,
      fps: 24,
      onWindowChange,
    });

    const well = container.querySelector('[data-timeline-well]') as HTMLElement;
    vi.spyOn(well, 'getBoundingClientRect').mockReturnValue({
      left: 100,
      right: 500,
      top: 0,
      bottom: 24,
      width: 400,
      height: 24,
      x: 100,
      y: 0,
      toJSON: () => ({}),
    });

    // Cursor at 25% across the track (frame 250), scroll up to zoom in (span 1000 -> 800)
    const wheelIn = new WheelEvent('wheel', { deltaY: -100, clientX: 200, bubbles: true, cancelable: true });
    well.dispatchEvent(wheelIn);
    expect(wheelIn.defaultPrevented).toBe(true);
    expect(onWindowChange).toHaveBeenLastCalledWith(50, 850);
  });

  it('renders a downsampled SVG sparkline behind the timeline selection when previewValues are provided', () => {
    const values = new Float64Array(600);
    for (let i = 0; i < values.length; i += 1) {
      values[i] = 75 + Math.sin(i / 20) * 10;
    }

    const container = render(GlobalTimelineBar, {
      frameCount: 600,
      frameOffset: 0,
      windowStart: 0,
      windowEnd: 599,
      fps: null,
      previewValues: values,
      previewInvertY: false,
      onWindowChange: vi.fn(),
    });

    const svg = container.querySelector('[data-timeline-sparkline]');
    expect(svg).not.toBeNull();
    const polyline = svg?.querySelector('polyline');
    const polygon = svg?.querySelector('polygon');
    expect(polyline?.getAttribute('points')?.split(' ').length).toBe(240);
    expect(polygon?.getAttribute('points')).toBeTruthy();

    const invertedContainer = render(GlobalTimelineBar, {
      frameCount: 600,
      frameOffset: 0,
      windowStart: 0,
      windowEnd: 599,
      fps: null,
      previewValues: values,
      previewInvertY: true,
      onWindowChange: vi.fn(),
    });

    const invertedPoints = invertedContainer
      .querySelector('[data-timeline-sparkline] polyline')
      ?.getAttribute('points');
    expect(invertedPoints).not.toBe(polyline?.getAttribute('points'));
  });
});

describe('HighlightsPopover', () => {
  it('renders single-row popover with inline label input, frame range jump button, and click-swatch OKLCH hue slider', () => {
    const onUpdateRange = vi.fn();
    const onZoomToRange = vi.fn();

    const container = render(HighlightsPopover, {
      highlightRanges: [{ id: 'hl-1', start: 120, end: 240, label: 'Opening', color: '#fbbf24', datasetIds: null }],
      datasets: [],
      fps: 24,
      onZoomToRange,
      onUpdateRange,
      onRemoveRange: vi.fn(),
      onClearAll: vi.fn(),
    });

    container.querySelector<HTMLButtonElement>('[data-highlights-trigger]')?.click();
    flushSync();

    const popover = container.querySelector<HTMLElement>('[data-highlights-popover]');
    expect(popover).not.toBeNull();
    expect(popover?.className).toContain('w-[36rem]');

    const labelInput = container.querySelector<HTMLInputElement>('[data-highlight-label-input="0"]');
    expect(labelInput).not.toBeNull();
    expect(labelInput?.value).toBe('Opening');

    const zoomBadge = container.querySelector<HTMLButtonElement>('[data-highlight-zoom="0"]');
    expect(zoomBadge?.textContent).toContain('F120–F240');
    expect(zoomBadge?.textContent).toContain(formatTimecode(120 / 24));

    labelInput!.focus();
    labelInput!.value = 'Dark scene';
    labelInput!.dispatchEvent(new Event('input', { bubbles: true }));
    labelInput!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    flushSync();
    expect(onUpdateRange).toHaveBeenLastCalledWith(0, { label: 'Dark scene' });

    expect(container.querySelector('[data-highlight-hue-slider="0"]')).toBeNull();
    container.querySelector<HTMLButtonElement>('[data-highlight-color-swatch="0"]')?.click();
    flushSync();

    const hueSlider = container.querySelector<HTMLInputElement>('[data-highlight-hue-slider="0"]');
    expect(hueSlider).not.toBeNull();
    hueSlider!.value = '210';
    hueSlider!.dispatchEvent(new Event('input', { bubbles: true }));
    expect(onUpdateRange).toHaveBeenLastCalledWith(0, { color: highlightColorFromHue(210) });
  });
});
