// @vitest-environment jsdom
import { flushSync, mount, unmount, type Component } from 'svelte';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { formatTimecode } from '../metricScale';
import GlobalTimelineBar from './GlobalTimelineBar.svelte';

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
  it('displays true original frame numbers and timecodes with non-zero frameOffset', () => {
    const onWindowChange = vi.fn();
    const onResetWindow = vi.fn();

    const container = render(GlobalTimelineBar, {
      frameCount: 200,
      frameOffset: 500,
      windowStart: 10,
      windowEnd: 59,
      fps: 24,
      onWindowChange,
      onResetWindow,
    });

    const startInput = container.querySelector('[data-window-start-input]') as HTMLInputElement;
    const endInput = container.querySelector('[data-window-end-input]') as HTMLInputElement;
    const readout = container.querySelector('[data-window-readout]') as HTMLElement;

    expect(startInput.value).toBe('510');
    expect(endInput.value).toBe('559');
    expect(startInput.min).toBe('500');
    expect(startInput.max).toBe('699');

    expect(readout.textContent).toContain('50 / 200f');
    expect(readout.textContent).toContain(formatTimecode(510 / 24));
    expect(readout.textContent).toContain(formatTimecode(559 / 24));
    expect(readout.textContent).not.toContain(formatTimecode(10 / 24));
  });

  it('commits clamped local indices from start/end number inputs and enforces start <= end', () => {
    const onWindowChange = vi.fn();
    const onResetWindow = vi.fn();

    const container = render(GlobalTimelineBar, {
      frameCount: 200,
      frameOffset: 500,
      windowStart: 10,
      windowEnd: 59,
      fps: null,
      onWindowChange,
      onResetWindow,
    });

    const startInput = container.querySelector('[data-window-start-input]') as HTMLInputElement;
    const endInput = container.querySelector('[data-window-end-input]') as HTMLInputElement;

    startInput.value = '525';
    startInput.dispatchEvent(new Event('input', { bubbles: true }));
    startInput.dispatchEvent(new Event('change', { bubbles: true }));
    expect(onWindowChange).toHaveBeenLastCalledWith(25, 59);

    startInput.value = '580';
    startInput.dispatchEvent(new Event('input', { bubbles: true }));
    startInput.dispatchEvent(new Event('change', { bubbles: true }));
    expect(onWindowChange).toHaveBeenLastCalledWith(80, 80);

    endInput.value = '505';
    endInput.dispatchEvent(new Event('input', { bubbles: true }));
    endInput.dispatchEvent(new Event('change', { bubbles: true }));
    expect(onWindowChange).toHaveBeenLastCalledWith(5, 5);

    endInput.value = '9999';
    endInput.dispatchEvent(new Event('input', { bubbles: true }));
    endInput.dispatchEvent(new Event('change', { bubbles: true }));
    expect(onWindowChange).toHaveBeenLastCalledWith(10, 199);
  });

  it('emits onWindowChange when range sliders move', () => {
    const onWindowChange = vi.fn();
    const onResetWindow = vi.fn();

    const container = render(GlobalTimelineBar, {
      frameCount: 200,
      frameOffset: 500,
      windowStart: 10,
      windowEnd: 150,
      fps: null,
      onWindowChange,
      onResetWindow,
    });

    const startSlider = container.querySelector('input[aria-label="Start frame slider"]') as HTMLInputElement;
    const endSlider = container.querySelector('input[aria-label="End frame slider"]') as HTMLInputElement;

    startSlider.value = '40';
    startSlider.dispatchEvent(new Event('input', { bubbles: true }));
    expect(onWindowChange).toHaveBeenLastCalledWith(40, 150);

    endSlider.value = '120';
    endSlider.dispatchEvent(new Event('input', { bubbles: true }));
    expect(onWindowChange).toHaveBeenLastCalledWith(10, 120);
  });

  it('disables Reset at full range and invokes onResetWindow when zoomed', () => {
    const onWindowChange = vi.fn();
    const onResetWindow = vi.fn();

    const fullContainer = render(GlobalTimelineBar, {
      frameCount: 200,
      frameOffset: 500,
      windowStart: 0,
      windowEnd: 199,
      fps: null,
      onWindowChange,
      onResetWindow,
    });
    const fullReset = fullContainer.querySelector('[data-window-reset]') as HTMLButtonElement;
    expect(fullReset.disabled).toBe(true);

    const zoomedContainer = render(GlobalTimelineBar, {
      frameCount: 200,
      frameOffset: 500,
      windowStart: 20,
      windowEnd: 120,
      fps: null,
      onWindowChange,
      onResetWindow,
    });
    const zoomedReset = zoomedContainer.querySelector('[data-window-reset]') as HTMLButtonElement;
    expect(zoomedReset.disabled).toBe(false);
    zoomedReset.click();
    expect(onResetWindow).toHaveBeenCalledTimes(1);
  });

  it('renders the recessed well and violet selection styling', () => {
    const container = render(GlobalTimelineBar, {
      frameCount: 200,
      frameOffset: 500,
      windowStart: 20,
      windowEnd: 120,
      fps: 24,
      onWindowChange: vi.fn(),
      onResetWindow: vi.fn(),
    });

    const well = container.querySelector('[data-timeline-well]') as HTMLElement;
    const activeBar = container.querySelector('[data-timeline-active-bar]') as HTMLElement;
    const readout = container.querySelector('[data-window-readout]') as HTMLElement;

    expect(well).not.toBeNull();
    expect(well.className).toContain('bg-well');
    expect(well.className).toContain('border-rule-strong');
    expect(activeBar).not.toBeNull();
    expect(activeBar.className).toContain('bg-accent/[0.14]');
    expect(activeBar.className).toContain('border-x-accent/70');
    expect(readout.textContent).toContain('(4.21s)');
  });

  it('accepts timestamp strings directly in default frame mode when fps is set', () => {
    const onWindowChange = vi.fn();

    const container = render(GlobalTimelineBar, {
      frameCount: 200,
      frameOffset: 500,
      windowStart: 10,
      windowEnd: 150,
      fps: 24,
      onWindowChange,
      onResetWindow: vi.fn(),
    });

    const startInput = container.querySelector('[data-window-start-input]') as HTMLInputElement;
    const endInput = container.querySelector('[data-window-end-input]') as HTMLInputElement;

    startInput.value = '00:25.000';
    startInput.dispatchEvent(new Event('input', { bubbles: true }));
    startInput.dispatchEvent(new Event('change', { bubbles: true }));
    expect(onWindowChange).toHaveBeenLastCalledWith(100, 150);

    startInput.value = '25s';
    startInput.dispatchEvent(new Event('input', { bubbles: true }));
    startInput.dispatchEvent(new Event('change', { bubbles: true }));
    expect(onWindowChange).toHaveBeenLastCalledWith(100, 150);

    endInput.value = '00:00:25.500';
    endInput.dispatchEvent(new Event('input', { bubbles: true }));
    endInput.dispatchEvent(new Event('change', { bubbles: true }));
    expect(onWindowChange).toHaveBeenLastCalledWith(10, 112);
  });

  it('switches to time input mode, parses timestamps and frames, clamps, and handles Escape cleanly', () => {
    const onWindowChange = vi.fn();

    const container = render(GlobalTimelineBar, {
      frameCount: 200,
      frameOffset: 500,
      windowStart: 10,
      windowEnd: 59,
      fps: 24,
      onWindowChange,
      onResetWindow: vi.fn(),
    });

    const timeModeBtn = container.querySelector('[data-input-mode="time"]') as HTMLButtonElement;
    const startInput = container.querySelector('[data-window-start-input]') as HTMLInputElement;
    const endInput = container.querySelector('[data-window-end-input]') as HTMLInputElement;

    timeModeBtn.click();
    flushSync();

    expect(timeModeBtn.getAttribute('aria-pressed')).toBe('true');
    expect(startInput.value).toBe('00:21.250');
    expect(endInput.value).toBe('00:23.292');

    // Plain seconds in time mode: 24.5s * 24 = 588 -> local 88
    endInput.value = '24.5';
    endInput.dispatchEvent(new Event('input', { bubbles: true }));
    endInput.dispatchEvent(new Event('change', { bubbles: true }));
    expect(onWindowChange).toHaveBeenLastCalledWith(10, 88);

    // Explicit frame syntax in time mode: f540 -> local 40
    startInput.value = 'f540';
    startInput.dispatchEvent(new Event('input', { bubbles: true }));
    startInput.dispatchEvent(new Event('change', { bubbles: true }));
    expect(onWindowChange).toHaveBeenLastCalledWith(40, 59);

    // Out-of-range timestamp clamps to displayMax (699 -> local 199)
    endInput.value = '83.5s';
    endInput.dispatchEvent(new Event('input', { bubbles: true }));
    endInput.dispatchEvent(new Event('change', { bubbles: true }));
    expect(onWindowChange).toHaveBeenLastCalledWith(10, 199);

    // Invalid input reverts without calling onWindowChange
    const callsBeforeInvalid = onWindowChange.mock.calls.length;
    startInput.value = '00:75.000';
    startInput.dispatchEvent(new Event('input', { bubbles: true }));
    startInput.dispatchEvent(new Event('change', { bubbles: true }));
    flushSync();
    expect(onWindowChange).toHaveBeenCalledTimes(callsBeforeInvalid);
    expect(startInput.value).toBe('00:21.250');

    // Escape reverts draft and suppresses subsequent blur commit
    startInput.focus();
    startInput.value = '00:25.000';
    startInput.dispatchEvent(new Event('input', { bubbles: true }));
    startInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    startInput.dispatchEvent(new Event('blur', { bubbles: true }));
    flushSync();
    expect(onWindowChange).toHaveBeenCalledTimes(callsBeforeInvalid);
    expect(startInput.value).toBe('00:21.250');
  });

  it('hides input mode toggle and reverts timestamps safely when fps is null', () => {
    const onWindowChange = vi.fn();

    const container = render(GlobalTimelineBar, {
      frameCount: 200,
      frameOffset: 500,
      windowStart: 10,
      windowEnd: 59,
      fps: null,
      onWindowChange,
      onResetWindow: vi.fn(),
    });

    expect(container.querySelector('[data-timeline-input-mode]')).toBeNull();

    const startInput = container.querySelector('[data-window-start-input]') as HTMLInputElement;
    startInput.value = '00:25.000';
    startInput.dispatchEvent(new Event('input', { bubbles: true }));
    startInput.dispatchEvent(new Event('change', { bubbles: true }));
    flushSync();

    expect(onWindowChange).not.toHaveBeenCalled();
    expect(startInput.value).toBe('510');
  });

  it('renders highlight bands on the track and places ticks outside the bar (bottom frames without FPS, top frames + bottom timestamps with FPS)', () => {
    const noFpsContainer = render(GlobalTimelineBar, {
      frameCount: 200,
      frameOffset: 500,
      windowStart: 0,
      windowEnd: 199,
      fps: null,
      highlightRanges: [
        { id: 'hl-1', start: 520, end: 560, color: '#fbbf24' },
        { id: 'hl-2', start: 600, end: 640, color: '#60a5fa' },
      ],
      onWindowChange: vi.fn(),
      onResetWindow: vi.fn(),
    });

    const bands = noFpsContainer.querySelectorAll('[data-timeline-highlight-band]');
    expect(bands).toHaveLength(2);
    expect(noFpsContainer.querySelector('[data-timeline-ticks-top]')).toBeNull();
    const bottomTicksNoFps = noFpsContainer.querySelector('[data-timeline-ticks-bottom]');
    expect(bottomTicksNoFps?.textContent).toContain('500');
    expect(bottomTicksNoFps?.textContent).toContain('699');
    // Track well itself has no tick text inside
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
      onResetWindow: vi.fn(),
    });

    const topTicks = fpsContainer.querySelector('[data-timeline-ticks-top]');
    const bottomTicks = fpsContainer.querySelector('[data-timeline-ticks-bottom]');
    expect(topTicks?.textContent).toContain('500');
    expect(topTicks?.textContent).toContain('699');
    expect(bottomTicks?.textContent).toContain(formatTimecode(500 / 24));
    expect(bottomTicks?.textContent).toContain(formatTimecode(699 / 24));
    expect(fpsContainer.querySelector('[data-timeline-well]')?.textContent?.trim()).toBe('');
  });
});
