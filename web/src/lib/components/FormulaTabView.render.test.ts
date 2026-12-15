// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { flushSync, mount, unmount, type Component } from 'svelte';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

const chartMocks = vi.hoisted(() => {
  const instances: Array<{
    group: string;
    setOption: ReturnType<typeof vi.fn>;
    getOption: ReturnType<typeof vi.fn>;
    dispatchAction: ReturnType<typeof vi.fn>;
    convertFromPixel: ReturnType<typeof vi.fn>;
    getWidth: ReturnType<typeof vi.fn>;
    getHeight: ReturnType<typeof vi.fn>;
    getDataURL: ReturnType<typeof vi.fn>;
    on: ReturnType<typeof vi.fn>;
    off: ReturnType<typeof vi.fn>;
    resize: ReturnType<typeof vi.fn>;
    dispose: ReturnType<typeof vi.fn>;
  }> = [];

  return { instances };
});

vi.mock('../echarts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../echarts')>();
  return {
    ...actual,
    registerChartTheme: vi.fn(() => 'av1ate-dark'),
    echarts: {
      ...actual.echarts,
      init: vi.fn(() => {
        const instance = {
          group: '',
          setOption: vi.fn(),
          getOption: vi.fn(() => ({})),
          dispatchAction: vi.fn(),
          convertFromPixel: vi.fn((_finder: unknown, px: number) => px),
          getWidth: vi.fn(() => 640),
          getHeight: vi.fn(() => 340),
          getDataURL: vi.fn(() => 'data:image/png;base64,iVBORw0KGgo='),
          on: vi.fn(),
          off: vi.fn(),
          resize: vi.fn(),
          dispose: vi.fn(),
        };
        chartMocks.instances.push(instance);
        return instance;
      }),
      connect: vi.fn(),
    },
  };
});

import type { FormulaExpression, FormulaTab, WorkspaceDataset } from '../types';
import { analyzeSeries, initWasmFromBytes } from '../wasm/client';
import FormulaTabView from './FormulaTabView.svelte';

const currentDir = dirname(fileURLToPath(import.meta.url));
const wasmPath = resolve(currentDir, '../wasm/pkg/metrics_wasm_bg.wasm');

class MockResizeObserver {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
}

const mounted: Array<Record<string, unknown>> = [];

function render<Props extends Record<string, any>>(ComponentType: Component<Props>, props: Props): HTMLElement {
  const target = document.createElement('div');
  document.body.appendChild(target);
  const instance = mount(ComponentType, { target, props });
  mounted.push(instance);
  flushSync();
  return target;
}

function makeButteraugliDataset(id: string, name: string, color: string, frameCount = 120): WorkspaceDataset {
  const primary = new Float64Array(frameCount);
  const qnorm = new Float64Array(frameCount);
  const infNorm = new Float64Array(frameCount);
  for (let i = 0; i < frameCount; i += 1) {
    primary[i] = 0.8 + Math.sin(i / 6) * 0.1;
    qnorm[i] = 1.2 + Math.sin(i / 6) * 0.15;
    infNorm[i] = 2.0 + Math.sin(i / 6) * 0.2;
  }

  const report = analyzeSeries(primary, {
    metric: 'butteraugli',
    qnorm,
    infNorm,
    qnormExp: 5,
    outlierSigma: 3.5,
  });

  return {
    id,
    name,
    metric: 'butteraugli',
    metricInferred: false,
    frameCount,
    columnCount: 3,
    primary,
    qnorm,
    infNorm,
    qnormExp: 5,
    color,
    report,
    outlierSigma: 3.5,
  };
}

function makeSsimu2Dataset(id: string, name: string, color: string, frameCount = 120): WorkspaceDataset {
  const primary = new Float64Array(frameCount);
  for (let i = 0; i < frameCount; i += 1) {
    primary[i] = 85 + Math.cos(i / 5) * 1.2;
  }

  const report = analyzeSeries(primary, { metric: 'ssimu2', outlierSigma: 3.5 });
  return {
    id,
    name,
    metric: 'ssimu2',
    metricInferred: false,
    frameCount,
    columnCount: 1,
    primary,
    qnorm: null,
    infNorm: null,
    qnormExp: 0,
    color,
    report,
    outlierSigma: 3.5,
  };
}

function makeFormulaTab(expressions: FormulaExpression[] = [], overrides: Partial<FormulaTab> = {}): FormulaTab {
  return {
    id: 'tab-formula-1',
    kind: 'formula',
    title: 'Formula',
    expressions,
    invertY: false,
    ...overrides,
  };
}

beforeAll(() => {
  if (typeof globalThis.ResizeObserver === 'undefined') {
    globalThis.ResizeObserver = MockResizeObserver as unknown as typeof ResizeObserver;
  }

  const bytes = readFileSync(wasmPath);
  initWasmFromBytes(bytes);
});

afterEach(() => {
  while (mounted.length > 0) {
    const instance = mounted.pop();
    if (instance) {
      unmount(instance);
    }
  }
  document.body.innerHTML = '';
  chartMocks.instances.length = 0;
});

describe('FormulaTabView', () => {
  it('renders empty state with Add expression CTA and dataset-aware starter presets', () => {
    const butter = makeButteraugliDataset('ds-b', 'butter.json', '#a78bfa');
    const ssimu2 = makeSsimu2Dataset('ds-s', 'ssimu2.json', '#60a5fa');
    const onAddExpression = vi.fn(() => null);

    const container = render(FormulaTabView, {
      tab: makeFormulaTab([]),
      datasets: [butter, ssimu2],
      frameCount: 120,
      frameOffset: 0,
      windowStart: 0,
      windowEnd: 119,
      fps: 24,
      onUpdateTab: vi.fn(),
      onAddExpression,
      onUpdateExpression: vi.fn(),
      onRemoveExpression: vi.fn(),
      onWindowChange: vi.fn(),
    });

    expect(container.querySelector('[data-formula-empty-state]')).not.toBeNull();
    expect(container.querySelector('[data-formula-empty-add]')).not.toBeNull();
    expect(container.textContent).not.toMatch(/av1ate/i);
    expect(container.querySelector('[data-formula-preset="inf-norm-spike-limiter"]')?.textContent).toContain(
      'butter.3norm + 0.25 * max(0, butter.inf - 2.5)',
    );
    expect(container.querySelector('[data-formula-preset="butter-spike-overshoot"]')?.textContent).toContain(
      'butter.inf - butter.3norm',
    );
    expect(container.querySelector('[data-formula-preset="rescaled-ssimu2"]')?.textContent).toContain(
      'rescale(ssimu2)',
    );
    expect(container.querySelector('[data-formula-preset="rescaled-butter"]')?.textContent).toContain(
      '1 - rescale(butter.3norm)',
    );
    expect(container.querySelector('[data-formula-preset="normalized-ssimu2-butter"]')).toBeNull();
    expect(container.querySelector('[data-formula-preset="normalized-ssimu2-butter-diff"]')?.textContent).toContain(
      'rescale(ssimu2) - (1 - rescale(butter.3norm))',
    );
    expect(container.querySelector('[data-formula-preset="combined-quality"]')).toBeNull();
    expect(container.querySelector('[data-formula-preset="clamped-ssimu2"]')).toBeNull();
    expect(container.querySelector('[data-formula-preset="delta-same-metric"]')).toBeNull();

    container.querySelector<HTMLButtonElement>('[data-formula-preset="inf-norm-spike-limiter"]')?.click();
    expect(onAddExpression).toHaveBeenCalledWith({
      expression: 'butter.3norm + 0.25 * max(0, butter.inf - 2.5)',
      label: 'Inf-norm spike limiter',
    });
  });

  it('evaluates expressions via real WASM, plots visible series, handles visibility, color picker, and delete', () => {
    const butter = makeButteraugliDataset('ds-b', 'butter.json', '#a78bfa');
    const ssimu2 = makeSsimu2Dataset('ds-s', 'ssimu2.json', '#60a5fa');
    const onUpdateExpression = vi.fn();
    const onRemoveExpression = vi.fn();

    const tab = makeFormulaTab([
      {
        id: 'expr-1',
        expression: 'butter.3norm + 0.25 * max(0, butter.inf - 2.5)',
        label: 'Inf-norm spike limiter',
        color: '#a78bfa',
        visible: true,
      },
      {
        id: 'expr-2',
        expression: 'clamp(ssimu2, 0, 100)',
        label: 'Clamped SSIMU2',
        color: '#60a5fa',
        visible: false,
      },
    ]);

    const container = render(FormulaTabView, {
      tab,
      datasets: [butter, ssimu2],
      frameCount: 120,
      frameOffset: 0,
      windowStart: 0,
      windowEnd: 119,
      fps: 24,
      onUpdateTab: vi.fn(),
      onAddExpression: vi.fn(() => null),
      onUpdateExpression,
      onRemoveExpression,
      onWindowChange: vi.fn(),
    });

    // Both expressions evaluate cleanly; live stats readout is shown.
    const stats1 = container.querySelector('[data-formula-stats="expr-1"]');
    expect(stats1).not.toBeNull();
    expect(stats1?.textContent).toContain('mean');
    expect(stats1?.textContent).toContain('p95');
    expect(container.querySelector('[data-formula-count-badge]')?.textContent).toContain('2/2 active');

    // Only visible expression (expr-1) is plotted in MetricChart.
    expect(chartMocks.instances.length).toBeGreaterThan(0);
    const lastCall = chartMocks.instances[0].setOption.mock.calls.at(-1);
    const option = lastCall?.[0] as { series?: Array<{ id?: string; type?: string }> } | undefined;
    const lineSeriesIds = (option?.series ?? []).filter((entry) => entry.type === 'line').map((entry) => entry.id);
    expect(lineSeriesIds).toEqual(['expr-1']);

    // Visibility toggle invokes onUpdateExpression with recordHistory=true.
    container.querySelector<HTMLButtonElement>('[data-formula-visibility="expr-2"]')?.click();
    expect(onUpdateExpression).toHaveBeenCalledWith('expr-2', { visible: true }, true);

    // Color picker opens and stays open when clicking inside or dragging hue slider.
    const colorTrigger = container.querySelector<HTMLButtonElement>('[data-formula-color-trigger="expr-1"]')!;
    colorTrigger.click();
    flushSync();
    const colorPicker = container.querySelector('[data-formula-color-picker="expr-1"]')!;
    expect(colorPicker).not.toBeNull();

    const hueSlider = colorPicker.querySelector<HTMLInputElement>('[data-formula-hue-slider="expr-1"]')!;
    hueSlider.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    hueSlider.value = '180';
    hueSlider.dispatchEvent(new Event('input', { bubbles: true }));
    flushSync();
    expect(container.querySelector('[data-formula-color-picker="expr-1"]')).not.toBeNull();
    expect(onUpdateExpression).toHaveBeenCalledWith(
      'expr-1',
      expect.objectContaining({ color: expect.any(String) }),
      false,
    );

    // Clicking outside closes the color picker.
    document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    document.body.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    flushSync();
    expect(container.querySelector('[data-formula-color-picker="expr-1"]')).toBeNull();

    // Delete button removes expression.
    container.querySelector<HTMLButtonElement>('[data-formula-delete="expr-2"]')?.click();
    expect(onRemoveExpression).toHaveBeenCalledWith('expr-2');
  });

  it('inserts variable chips at the active cursor position and creates a row when none is focused', () => {
    const butter = makeButteraugliDataset('ds-b', 'butter.json', '#a78bfa');
    const onAddExpression = vi.fn(() => null);
    const onUpdateExpression = vi.fn();

    const emptyContainer = render(FormulaTabView, {
      tab: makeFormulaTab([]),
      datasets: [butter],
      frameCount: 120,
      frameOffset: 0,
      windowStart: 0,
      windowEnd: 119,
      fps: 24,
      onUpdateTab: vi.fn(),
      onAddExpression,
      onUpdateExpression,
      onRemoveExpression: vi.fn(),
      onWindowChange: vi.fn(),
    });

    emptyContainer.querySelector<HTMLButtonElement>('[data-formula-var-chip="butter.3norm"]')?.click();
    expect(onAddExpression).toHaveBeenCalledWith({ expression: 'butter.3norm' });

    const populatedContainer = render(FormulaTabView, {
      tab: makeFormulaTab([
        {
          id: 'expr-1',
          expression: 'max(, 1)',
          label: '',
          color: '#a78bfa',
          visible: true,
        },
      ]),
      datasets: [butter],
      frameCount: 120,
      frameOffset: 0,
      windowStart: 0,
      windowEnd: 119,
      fps: 24,
      onUpdateTab: vi.fn(),
      onAddExpression: vi.fn(() => null),
      onUpdateExpression,
      onRemoveExpression: vi.fn(),
      onWindowChange: vi.fn(),
    });

    const input = populatedContainer.querySelector<HTMLInputElement>('[data-formula-input="expr-1"]')!;
    input.focus();
    input.setSelectionRange(4, 4);
    flushSync();

    populatedContainer.querySelector<HTMLButtonElement>('[data-formula-var-chip="butter.qnorm"]')?.click();
    expect(onUpdateExpression).toHaveBeenCalledWith('expr-1', { expression: 'max(butter.qnorm, 1)' }, false);
  });

  it('displays inline column errors with error-span highlights and amber warnings for division by zero', () => {
    const butter1 = makeButteraugliDataset('ds-b1', 'butter1.json', '#a78bfa', 10);
    const butter2 = makeButteraugliDataset('ds-b2', 'butter2.json', '#60a5fa', 10);

    const container = render(FormulaTabView, {
      tab: makeFormulaTab([
        {
          id: 'expr-err',
          expression: '1 + nope',
          label: 'Unknown',
          color: '#a78bfa',
          visible: true,
        },
        {
          id: 'expr-eof',
          expression: 'butter1.3norm + ',
          label: 'EOF',
          color: '#34d399',
          visible: true,
        },
        {
          id: 'expr-warn',
          expression: 'if(frame > 0, butter1.3norm / frame, butter1.3norm / 0)',
          label: 'Partial NaN',
          color: '#60a5fa',
          visible: true,
        },
      ]),
      datasets: [butter1, butter2],
      frameCount: 10,
      frameOffset: 0,
      windowStart: 0,
      windowEnd: 9,
      fps: null,
      onUpdateTab: vi.fn(),
      onAddExpression: vi.fn(() => null),
      onUpdateExpression: vi.fn(),
      onRemoveExpression: vi.fn(),
      onWindowChange: vi.fn(),
    });

    const errText = container.querySelector('[data-formula-error="expr-err"]')?.textContent ?? '';
    expect(errText).toContain('col 5:');
    expect(errText).toContain("unknown variable 'nope'");

    const errHighlight = container.querySelector('[data-expr-error-backdrop="expr-err"] [data-expr-error-highlight]');
    expect(errHighlight).not.toBeNull();
    expect(errHighlight?.textContent).toBe('nope');

    const eofHighlight = container.querySelector('[data-expr-error-backdrop="expr-eof"] [data-expr-error-highlight]');
    expect(eofHighlight).not.toBeNull();
    expect(eofHighlight?.textContent?.length).toBe(1);

    const warnText = container.querySelector('[data-formula-warning="expr-warn"]')?.textContent ?? '';
    expect(warnText).toContain('division by zero');
    expect(warnText).toContain('1 NaN');
  });

  it('collapses/expands sidebar, toggles Invert Y, and keeps f(x) popover open on inside clicks', () => {
    const butter = makeButteraugliDataset('ds-b', 'butter.json', '#a78bfa');
    const onUpdateTab = vi.fn();

    const container = render(FormulaTabView, {
      tab: makeFormulaTab([], { invertY: false }),
      datasets: [butter],
      frameCount: 120,
      frameOffset: 0,
      windowStart: 0,
      windowEnd: 119,
      fps: 24,
      onUpdateTab,
      onAddExpression: vi.fn(() => null),
      onUpdateExpression: vi.fn(),
      onRemoveExpression: vi.fn(),
      onWindowChange: vi.fn(),
    });

    // Open f(x) reference popover and click inside — stays open.
    container.querySelector<HTMLButtonElement>('[data-formula-fn-help-trigger]')?.click();
    flushSync();
    const fnPopover = container.querySelector<HTMLElement>('[data-formula-fn-help-popover]')!;
    expect(fnPopover).not.toBeNull();
    fnPopover.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    fnPopover.click();
    flushSync();
    expect(container.querySelector('[data-formula-fn-help-popover]')).not.toBeNull();

    // Toggle Invert Y.
    container.querySelector<HTMLButtonElement>('[data-formula-invert-y]')?.click();
    expect(onUpdateTab).toHaveBeenCalledWith({ invertY: true });

    // Collapse and expand sidebar.
    expect(container.querySelector('[data-formula-sidebar]')).not.toBeNull();
    const toggleBtn = container.querySelector<HTMLButtonElement>('[data-formula-sidebar-toggle]')!;
    toggleBtn.click();
    flushSync();
    expect(container.querySelector('[data-formula-sidebar]')).toBeNull();

    toggleBtn.click();
    flushSync();
    expect(container.querySelector('[data-formula-sidebar]')).not.toBeNull();
  });

  it('places Formula Help and Presets at top-left of the toolbar and applies gated presets from the dropdown', () => {
    const butter = makeButteraugliDataset('ds-b', 'butter.json', '#a78bfa');
    const onAddExpression = vi.fn(() => null);

    const container = render(FormulaTabView, {
      tab: makeFormulaTab([]),
      datasets: [butter],
      frameCount: 120,
      frameOffset: 0,
      windowStart: 0,
      windowEnd: 119,
      fps: 24,
      onUpdateTab: vi.fn(),
      onAddExpression,
      onUpdateExpression: vi.fn(),
      onRemoveExpression: vi.fn(),
      onWindowChange: vi.fn(),
    });

    const toolbar = container.querySelector('[data-formula-toolbar]')!;
    const toolbarButtons = Array.from(toolbar.querySelectorAll('button'));
    expect(toolbarButtons[0]?.hasAttribute('data-formula-fn-help-trigger')).toBe(true);
    expect(toolbarButtons[0]?.textContent).toContain('Formula Help');
    const presetsTrigger = toolbarButtons[1]!;
    expect(presetsTrigger?.hasAttribute('data-formula-presets-trigger')).toBe(true);
    expect(presetsTrigger?.textContent).toContain('Presets');

    // Open Presets dropdown, verify left alignment and apply a Butteraugli preset.
    presetsTrigger.click();
    flushSync();
    const presetsPopover = container.querySelector<HTMLElement>('[data-formula-presets-popover]')!;
    expect(presetsPopover).not.toBeNull();
    expect(presetsPopover.className).toContain('left-0');
    expect(presetsPopover.querySelector('[data-formula-toolbar-preset="normalized-ssimu2-butter"]')).toBeNull();

    const presetBtn = presetsPopover.querySelector<HTMLButtonElement>(
      '[data-formula-toolbar-preset="inf-norm-spike-limiter"]',
    )!;
    expect(presetBtn).not.toBeNull();
    presetBtn.click();
    flushSync();
    expect(onAddExpression).toHaveBeenCalledWith({
      expression: 'butter.3norm + 0.25 * max(0, butter.inf - 2.5)',
      label: 'Inf-norm spike limiter',
    });
    expect(container.querySelector('[data-formula-presets-popover]')).toBeNull();
  });

  it('resizes the expression sidebar via gutter drag (clamped to 260px..68%) and resets to 420px on double-click', () => {
    const butter = makeButteraugliDataset('ds-b', 'butter.json', '#a78bfa');

    const container = render(FormulaTabView, {
      tab: makeFormulaTab([]),
      datasets: [butter],
      frameCount: 120,
      frameOffset: 0,
      windowStart: 0,
      windowEnd: 119,
      fps: 24,
      onUpdateTab: vi.fn(),
      onAddExpression: vi.fn(() => null),
      onUpdateExpression: vi.fn(),
      onRemoveExpression: vi.fn(),
      onWindowChange: vi.fn(),
    });

    const sidebar = container.querySelector<HTMLElement>('[data-formula-sidebar]')!;
    const gutter = container.querySelector<HTMLElement>('[data-formula-sidebar-gutter]')!;
    const splitBody = sidebar.parentElement!;
    vi.spyOn(splitBody, 'getBoundingClientRect').mockReturnValue({
      x: 0,
      y: 0,
      left: 0,
      top: 0,
      right: 1000,
      bottom: 600,
      width: 1000,
      height: 600,
      toJSON: () => ({}),
    });

    expect(sidebar.style.width).toBe('420px');

    const PointerEventCtor = globalThis.PointerEvent ?? MouseEvent;
    gutter.dispatchEvent(new PointerEventCtor('pointerdown', { button: 0, clientX: 420, bubbles: true }));
    gutter.dispatchEvent(new PointerEventCtor('pointermove', { button: 0, clientX: 520, bubbles: true }));
    flushSync();
    expect(sidebar.style.width).toBe('520px');

    // Clamps to 68% of 1000px = 680px.
    gutter.dispatchEvent(new PointerEventCtor('pointermove', { button: 0, clientX: 900, bubbles: true }));
    flushSync();
    expect(sidebar.style.width).toBe('680px');

    // Clamps to minimum 260px.
    gutter.dispatchEvent(new PointerEventCtor('pointermove', { button: 0, clientX: 50, bubbles: true }));
    flushSync();
    expect(sidebar.style.width).toBe('260px');

    gutter.dispatchEvent(new PointerEventCtor('pointerup', { button: 0, clientX: 50, bubbles: true }));
    flushSync();

    // Double-click resets to default 420px.
    gutter.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
    flushSync();
    expect(sidebar.style.width).toBe('420px');
  });

  it('triggers onDetachEditor from Split to tab button and hides inline sidebar when editorDetached is true', () => {
    const butter = makeButteraugliDataset('ds-b', 'butter.json', '#a78bfa');
    const onDetachEditor = vi.fn();

    const inlineContainer = render(FormulaTabView, {
      tab: makeFormulaTab([]),
      datasets: [butter],
      frameCount: 120,
      frameOffset: 0,
      windowStart: 0,
      windowEnd: 119,
      fps: 24,
      editorDetached: false,
      onDetachEditor,
      onUpdateTab: vi.fn(),
      onAddExpression: vi.fn(() => null),
      onUpdateExpression: vi.fn(),
      onRemoveExpression: vi.fn(),
      onWindowChange: vi.fn(),
    });

    const detachBtn = inlineContainer.querySelector<HTMLButtonElement>('[data-formula-detach-btn]')!;
    expect(detachBtn).not.toBeNull();
    expect(detachBtn.getAttribute('title')).toBeNull();
    detachBtn.click();
    expect(onDetachEditor).toHaveBeenCalledTimes(1);

    const detachedContainer = render(FormulaTabView, {
      tab: makeFormulaTab([]),
      datasets: [butter],
      frameCount: 120,
      frameOffset: 0,
      windowStart: 0,
      windowEnd: 119,
      fps: 24,
      editorDetached: true,
      onDetachEditor,
      onUpdateTab: vi.fn(),
      onAddExpression: vi.fn(() => null),
      onUpdateExpression: vi.fn(),
      onRemoveExpression: vi.fn(),
      onWindowChange: vi.fn(),
    });

    expect(detachedContainer.querySelector('[data-formula-sidebar]')).toBeNull();
    expect(detachedContainer.querySelector('[data-formula-sidebar-gutter]')).toBeNull();
    const focusDetachedBtn = detachedContainer.querySelector<HTMLButtonElement>('[data-formula-focus-detached]')!;
    expect(focusDetachedBtn).not.toBeNull();
    focusDetachedBtn.click();
    expect(onDetachEditor).toHaveBeenCalledTimes(2);
  });

  it('reverses visible series order for MetricChart z-order and triggers onReorderExpressions from layer buttons', () => {
    const butter = makeButteraugliDataset('ds-b', 'butter.json', '#a78bfa');
    const onReorderExpressions = vi.fn();

    const container = render(FormulaTabView, {
      tab: makeFormulaTab([
        { id: 'expr-top', expression: 'butter.3norm', label: 'Top', color: '#a78bfa', visible: true },
        { id: 'expr-bottom', expression: 'butter.qnorm', label: 'Bottom', color: '#60a5fa', visible: true },
      ]),
      datasets: [butter],
      frameCount: 120,
      frameOffset: 0,
      windowStart: 0,
      windowEnd: 119,
      fps: 24,
      onReorderExpressions,
      onUpdateTab: vi.fn(),
      onAddExpression: vi.fn(() => null),
      onUpdateExpression: vi.fn(),
      onRemoveExpression: vi.fn(),
      onWindowChange: vi.fn(),
    });

    // Top expression in list is passed last to ECharts so it renders on top (highest z-order).
    const lastCall = chartMocks.instances[0].setOption.mock.calls.at(-1);
    const option = lastCall?.[0] as { series?: Array<{ id?: string; type?: string }> } | undefined;
    const lineSeriesIds = (option?.series ?? []).filter((entry) => entry.type === 'line').map((entry) => entry.id);
    expect(lineSeriesIds).toEqual(['expr-bottom', 'expr-top']);

    // Clicking Move Up on the second expression moves index 1 -> 0.
    container.querySelector<HTMLButtonElement>('[data-formula-move-up="expr-bottom"]')?.click();
    expect(onReorderExpressions).toHaveBeenCalledWith(1, 0);
  });

  it('shows formula autocomplete popover and supports Arrow navigation, Tab completion, Escape, and click selection', () => {
    const butter = makeButteraugliDataset('ds-b', 'butter.json', '#a78bfa');
    const onUpdateExpression = vi.fn();

    const container = render(FormulaTabView, {
      tab: makeFormulaTab([
        { id: 'expr-1', expression: 'but', label: '', color: '#a78bfa', visible: true },
        { id: 'expr-2', expression: 'cla', label: '', color: '#60a5fa', visible: true },
      ]),
      datasets: [butter],
      frameCount: 120,
      frameOffset: 0,
      windowStart: 0,
      windowEnd: 119,
      fps: 24,
      onUpdateTab: vi.fn(),
      onAddExpression: vi.fn(() => null),
      onUpdateExpression,
      onRemoveExpression: vi.fn(),
      onWindowChange: vi.fn(),
    });

    const input1 = container.querySelector<HTMLInputElement>('[data-formula-input="expr-1"]')!;
    input1.focus();
    input1.setSelectionRange(3, 3);
    input1.dispatchEvent(new FocusEvent('focus'));
    flushSync();

    const listbox1 = container.querySelector('[data-formula-autocomplete="expr-1"]');
    expect(listbox1).not.toBeNull();
    expect(listbox1?.querySelector('[data-formula-autocomplete-option="butter.3norm"]')).not.toBeNull();

    // ArrowDown moves selection to the second option, then Tab accepts it.
    input1.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
    flushSync();
    const secondOption = listbox1?.querySelectorAll('[role="option"]')[1];
    expect(secondOption?.getAttribute('aria-selected')).toBe('true');

    input1.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true }));
    flushSync();
    expect(onUpdateExpression).toHaveBeenCalledWith(
      'expr-1',
      { expression: secondOption?.getAttribute('data-formula-autocomplete-option') },
      false,
    );

    // Function completion inserts () and Escape dismisses without errors.
    const input2 = container.querySelector<HTMLInputElement>('[data-formula-input="expr-2"]')!;
    input2.focus();
    input2.setSelectionRange(3, 3);
    input2.dispatchEvent(new FocusEvent('focus'));
    flushSync();

    const listbox2 = container.querySelector('[data-formula-autocomplete="expr-2"]');
    expect(listbox2).not.toBeNull();

    input2.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    flushSync();
    expect(container.querySelector('[data-formula-autocomplete="expr-2"]')).toBeNull();

    // Re-focusing re-opens autocomplete; clicking clamp inserts clamp().
    input2.dispatchEvent(new FocusEvent('focus'));
    flushSync();
    const clampBtn = container.querySelector<HTMLButtonElement>('[data-formula-autocomplete-option="clamp"]')!;
    expect(clampBtn).not.toBeNull();
    clampBtn.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    clampBtn.click();
    flushSync();
    expect(onUpdateExpression).toHaveBeenCalledWith('expr-2', { expression: 'clamp()' }, false);
  });
});
