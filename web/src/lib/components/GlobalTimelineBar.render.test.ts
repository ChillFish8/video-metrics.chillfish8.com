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
});
