// @vitest-environment jsdom
import { flushSync, mount, unmount, type Component } from 'svelte';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { graphInteraction } from '../graphInteraction.svelte';
import { formatTimecode } from '../metricScale';
import { highlightColorFromHue } from '../oklchColor';
import type { AnalyticsReport, HighlightRange, WorkspaceDataset } from '../types';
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

function makeDatasets(): WorkspaceDataset[] {
  const emptyReport = {} as AnalyticsReport;
  return [
    {
      id: 'ds-1',
      name: 'encode_a.json',
      metric: 'ssimu2',
      metricInferred: false,
      frameCount: 400,
      columnCount: 1,
      primary: new Float64Array(0),
      qnorm: null,
      infNorm: null,
      qnormExp: 3,
      color: '#60a5fa',
      report: emptyReport,
      outlierSigma: 3.5,
    },
    {
      id: 'ds-2',
      name: 'encode_b.json',
      metric: 'ssimu2',
      metricInferred: false,
      frameCount: 400,
      columnCount: 1,
      primary: new Float64Array(0),
      qnorm: null,
      infNorm: null,
      qnormExp: 3,
      color: '#f472b6',
      report: emptyReport,
      outlierSigma: 3.5,
    },
  ];
}

function makeRanges(): HighlightRange[] {
  return [
    { id: 'hl-1', start: 120, end: 240, label: 'Opening', color: '#fbbf24', datasetIds: null },
    { id: 'hl-2', start: 300, end: 360, color: '#22d3ee', datasetIds: ['ds-1'] },
  ];
}

afterEach(() => {
  while (mounted.length > 0) {
    const instance = mounted.pop();
    if (instance) {
      unmount(instance);
    }
  }
  graphInteraction.clearSelectedHighlight();
  graphInteraction.setAnchorFrame(null);
  document.body.innerHTML = '';
  vi.restoreAllMocks();
});

describe('HighlightsPopover', () => {
  it('renders a single-row layout in exact element order with inline local dataset checklist', () => {
    const onZoomToRange = vi.fn();
    const onUpdateRange = vi.fn();
    const ranges = makeRanges();

    const container = render(HighlightsPopover, {
      highlightRanges: ranges,
      datasets: makeDatasets(),
      fps: 24,
      onZoomToRange,
      onUpdateRange,
      onRemoveRange: vi.fn(),
      onClearAll: vi.fn(),
    });

    container.querySelector<HTMLButtonElement>('[data-highlights-trigger]')?.click();
    flushSync();

    const row = container.querySelector<HTMLElement>('[data-highlight-row="0"]');
    expect(row).not.toBeNull();

    const swatch = row!.querySelector<HTMLButtonElement>('[data-highlight-color-swatch="0"]');
    const labelInput = row!.querySelector<HTMLInputElement>('[data-highlight-label-input="0"]');
    const zoomBtn = row!.querySelector<HTMLButtonElement>('[data-highlight-zoom="0"]');
    const scopeGroup = row!.querySelector<HTMLElement>('[data-highlight-scope="0"]');
    const deleteBtn = row!.querySelector<HTMLButtonElement>('[data-highlight-delete="0"]');

    expect(swatch).not.toBeNull();
    expect(labelInput).not.toBeNull();
    expect(zoomBtn).not.toBeNull();
    expect(scopeGroup).not.toBeNull();
    expect(deleteBtn).not.toBeNull();

    // Verify exact horizontal order: swatch -> name -> range -> Global/Local -> delete
    expect(swatch!.compareDocumentPosition(labelInput!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(labelInput!.compareDocumentPosition(zoomBtn!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(zoomBtn!.compareDocumentPosition(scopeGroup!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(scopeGroup!.compareDocumentPosition(deleteBtn!) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    expect(labelInput!.value).toBe('Opening');
    expect(labelInput!.placeholder).toBe('Highlight 1');
    expect(zoomBtn!.textContent).toContain('F120–F240');
    expect(zoomBtn!.textContent).toContain(formatTimecode(120 / 24));

    zoomBtn!.click();
    flushSync();
    expect(onZoomToRange).toHaveBeenCalledWith(ranges[0]);

    // Row 0 is Global so no local dataset checklist strip; Row 1 is Local so checklist is shown underneath
    expect(container.querySelector('[data-highlight-local-datasets="0"]')).toBeNull();
    const localStrip = container.querySelector('[data-highlight-local-datasets="1"]');
    expect(localStrip).not.toBeNull();
    expect(localStrip!.querySelectorAll('[data-highlight-dataset-checkbox]')).toHaveLength(2);

    // Clicking Local on row 0 updates datasetIds
    scopeGroup!.querySelector<HTMLButtonElement>('[data-scope-option="local"]')!.click();
    flushSync();
    expect(onUpdateRange).toHaveBeenLastCalledWith(0, { datasetIds: ['ds-1'] });
  });

  it('hides the OKLCH hue slider by default and toggles it when clicking a color swatch', () => {
    const onUpdateRange = vi.fn();

    const container = render(HighlightsPopover, {
      highlightRanges: makeRanges(),
      datasets: makeDatasets(),
      fps: null,
      onZoomToRange: vi.fn(),
      onUpdateRange,
      onRemoveRange: vi.fn(),
      onClearAll: vi.fn(),
    });

    container.querySelector<HTMLButtonElement>('[data-highlights-trigger]')?.click();
    flushSync();

    // Hidden by default
    expect(container.querySelector('[data-highlight-hue-slider="0"]')).toBeNull();
    expect(container.querySelector('[data-highlight-colors="0"]')).toBeNull();
    expect(container.querySelector('[data-highlight-hue-slider="1"]')).toBeNull();

    // Click row 0 swatch -> opens row 0 OKLCH hue slider + presets only
    const swatch0 = container.querySelector<HTMLButtonElement>('[data-highlight-color-swatch="0"]')!;
    swatch0.click();
    flushSync();

    const hueSlider0 = container.querySelector<HTMLInputElement>('[data-highlight-hue-slider="0"]');
    expect(hueSlider0).not.toBeNull();
    expect(container.querySelector('[data-highlight-colors="0"]')).not.toBeNull();
    expect(container.querySelector('[data-highlight-hue-slider="1"]')).toBeNull();

    // Dragging hue slider updates color and keeps popover open
    hueSlider0!.value = '210';
    hueSlider0!.dispatchEvent(new Event('input', { bubbles: true }));
    flushSync();
    expect(onUpdateRange).toHaveBeenLastCalledWith(0, { color: highlightColorFromHue(210) });
    expect(container.querySelector('[data-highlights-popover]')).not.toBeNull();

    // Clicking preset updates color and keeps popover open
    container.querySelector<HTMLButtonElement>('[data-highlight-colors="0"] [data-highlight-color="cyan"]')!.click();
    flushSync();
    expect(onUpdateRange).toHaveBeenLastCalledWith(0, { color: '#22d3ee' });
    expect(container.querySelector('[data-highlights-popover]')).not.toBeNull();

    // Clicking row 1 swatch closes row 0 picker and opens row 1 picker
    const swatch1 = container.querySelector<HTMLButtonElement>('[data-highlight-color-swatch="1"]')!;
    swatch1.click();
    flushSync();
    expect(container.querySelector('[data-highlight-hue-slider="0"]')).toBeNull();
    expect(container.querySelector('[data-highlight-hue-slider="1"]')).not.toBeNull();

    // Clicking row 1 swatch again toggles it closed
    swatch1.click();
    flushSync();
    expect(container.querySelector('[data-highlight-hue-slider="1"]')).toBeNull();
    expect(container.querySelector('[data-highlights-popover]')).not.toBeNull();
  });

  it('saves editable name on Enter/blur and cancels on Escape without closing the popover', () => {
    const onUpdateRange = vi.fn();

    const container = render(HighlightsPopover, {
      highlightRanges: makeRanges(),
      datasets: makeDatasets(),
      fps: 24,
      onZoomToRange: vi.fn(),
      onUpdateRange,
      onRemoveRange: vi.fn(),
      onClearAll: vi.fn(),
    });

    container.querySelector<HTMLButtonElement>('[data-highlights-trigger]')?.click();
    flushSync();

    const labelInput = container.querySelector<HTMLInputElement>('[data-highlight-label-input="0"]')!;
    labelInput.focus();
    labelInput.value = 'Mistake';
    labelInput.dispatchEvent(new Event('input', { bubbles: true }));
    flushSync();

    // Escape cancels without calling onUpdateRange and keeps popover open
    labelInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    flushSync();

    expect(onUpdateRange).not.toHaveBeenCalled();
    expect(labelInput.value).toBe('Opening');
    expect(container.querySelector('[data-highlights-popover]')).not.toBeNull();

    // Enter saves trimmed label and keeps popover open
    labelInput.focus();
    labelInput.value = '  Dark scene  ';
    labelInput.dispatchEvent(new Event('input', { bubbles: true }));
    labelInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    flushSync();

    expect(onUpdateRange).toHaveBeenCalledTimes(1);
    expect(onUpdateRange).toHaveBeenLastCalledWith(0, { label: 'Dark scene' });
    expect(container.querySelector('[data-highlights-popover]')).not.toBeNull();
  });

  it('requires two clicks to delete a highlight and cancels confirmation when clicking elsewhere or another row', () => {
    const onRemoveRange = vi.fn();

    const container = render(HighlightsPopover, {
      highlightRanges: makeRanges(),
      datasets: makeDatasets(),
      fps: null,
      onZoomToRange: vi.fn(),
      onUpdateRange: vi.fn(),
      onRemoveRange,
      onClearAll: vi.fn(),
    });

    container.querySelector<HTMLButtonElement>('[data-highlights-trigger]')?.click();
    flushSync();

    const delete0 = container.querySelector<HTMLButtonElement>('[data-highlight-delete="0"]')!;
    const delete1 = container.querySelector<HTMLButtonElement>('[data-highlight-delete="1"]')!;

    // 1st click arms confirmation and does NOT delete
    delete0.click();
    flushSync();
    expect(onRemoveRange).not.toHaveBeenCalled();
    expect(delete0.getAttribute('aria-label')).toBe('Confirm delete highlight');
    expect(delete0.textContent?.trim()).toBe('Confirm');

    // Arming row 1 cancels row 0 confirmation
    delete1.click();
    flushSync();
    expect(onRemoveRange).not.toHaveBeenCalled();
    expect(delete0.getAttribute('aria-label')).not.toBe('Confirm delete highlight');
    expect(delete1.getAttribute('aria-label')).toBe('Confirm delete highlight');

    // Clicking elsewhere inside the popover cancels row 1 confirmation
    container.querySelector<HTMLElement>('[data-highlights-popover]')!.click();
    flushSync();
    expect(delete1.getAttribute('aria-label')).not.toBe('Confirm delete highlight');

    // Re-arm row 0 then confirm on 2nd click -> calls onRemoveRange(0)
    delete0.click();
    flushSync();
    expect(onRemoveRange).not.toHaveBeenCalled();

    delete0.click();
    flushSync();
    expect(onRemoveRange).toHaveBeenCalledTimes(1);
    expect(onRemoveRange).toHaveBeenCalledWith(0);
  });

  it('requires two clicks on Clear all and clears both onClearAll and graphInteraction state', () => {
    const onClearAll = vi.fn();
    graphInteraction.selectHighlight('hl-1');
    graphInteraction.setAnchorFrame(240);

    const container = render(HighlightsPopover, {
      highlightRanges: makeRanges(),
      datasets: makeDatasets(),
      fps: null,
      onZoomToRange: vi.fn(),
      onUpdateRange: vi.fn(),
      onRemoveRange: vi.fn(),
      onClearAll,
    });

    container.querySelector<HTMLButtonElement>('[data-highlights-trigger]')?.click();
    flushSync();

    const clearAllBtn = container.querySelector<HTMLButtonElement>('[data-highlights-clear-all]')!;

    // 1st click arms confirmation and does NOT call onClearAll
    clearAllBtn.click();
    flushSync();
    expect(onClearAll).not.toHaveBeenCalled();
    expect(clearAllBtn.textContent?.trim()).toBe('Confirm clear?');
    expect(graphInteraction.selectedHighlightId).toBe('hl-1');
    expect(graphInteraction.anchorFrame).toBe(240);

    // 2nd click clears all highlights AND graphInteraction state
    clearAllBtn.click();
    flushSync();
    expect(onClearAll).toHaveBeenCalledTimes(1);
    expect(graphInteraction.selectedHighlightId).toBeNull();
    expect(graphInteraction.anchorFrame).toBeNull();
  });

  it('saves name on blur, cross-cancels confirmations, avoids duplicate native titles, and resets on clickOutside', () => {
    const onUpdateRange = vi.fn();

    const container = render(HighlightsPopover, {
      highlightRanges: makeRanges(),
      datasets: makeDatasets(),
      fps: 24,
      onZoomToRange: vi.fn(),
      onUpdateRange,
      onRemoveRange: vi.fn(),
      onClearAll: vi.fn(),
    });

    container.querySelector<HTMLButtonElement>('[data-highlights-trigger]')?.click();
    flushSync();

    // Open color picker and verify no native title attributes are duplicated on Tooltip-wrapped controls
    container.querySelector<HTMLButtonElement>('[data-highlight-color-swatch="0"]')!.click();
    flushSync();
    expect(container.querySelector('[data-highlights-popover] [title]')).toBeNull();

    // Blur saves edited name without closing popover
    const labelInput = container.querySelector<HTMLInputElement>('[data-highlight-label-input="1"]')!;
    labelInput.focus();
    labelInput.value = 'Action beat';
    labelInput.dispatchEvent(new Event('input', { bubbles: true }));
    labelInput.blur();
    flushSync();
    expect(onUpdateRange).toHaveBeenLastCalledWith(1, { label: 'Action beat' });
    expect(container.querySelector('[data-highlights-popover]')).not.toBeNull();

    // Arming Clear all then arming row delete cancels Clear all
    const clearAllBtn = container.querySelector<HTMLButtonElement>('[data-highlights-clear-all]')!;
    const delete0 = container.querySelector<HTMLButtonElement>('[data-highlight-delete="0"]')!;
    clearAllBtn.click();
    flushSync();
    expect(clearAllBtn.textContent?.trim()).toBe('Confirm clear?');

    delete0.click();
    flushSync();
    expect(clearAllBtn.textContent?.trim()).toBe('Clear all');
    expect(delete0.getAttribute('aria-label')).toBe('Confirm delete highlight');

    // Clicking outside closes popover and resets transient state on reopen
    document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
    document.body.dispatchEvent(new MouseEvent('click', { bubbles: true }));
    flushSync();
    expect(container.querySelector('[data-highlights-popover]')).toBeNull();

    container.querySelector<HTMLButtonElement>('[data-highlights-trigger]')?.click();
    flushSync();
    expect(container.querySelector('[data-highlight-hue-slider="0"]')).toBeNull();
    expect(
      container.querySelector<HTMLButtonElement>('[data-highlight-delete="0"]')!.getAttribute('aria-label'),
    ).not.toBe('Confirm delete highlight');
  });

  it('keeps Clear all and Delete armed after document click listeners run and disarms on clicks inside the popover', () => {
    const onClearAll = vi.fn();
    const onRemoveRange = vi.fn();
    const documentClickSpy = vi.fn();
    document.addEventListener('click', documentClickSpy, true);

    try {
      graphInteraction.selectHighlight('hl-1');
      graphInteraction.setAnchorFrame(240);

      const container = render(HighlightsPopover, {
        highlightRanges: makeRanges(),
        datasets: makeDatasets(),
        fps: null,
        onZoomToRange: vi.fn(),
        onUpdateRange: vi.fn(),
        onRemoveRange,
        onClearAll,
      });

      container.querySelector<HTMLButtonElement>('[data-highlights-trigger]')?.click();
      flushSync();
      documentClickSpy.mockClear();

      const clearAllBtn = container.querySelector<HTMLButtonElement>('[data-highlights-clear-all]')!;
      const deleteBtn = container.querySelector<HTMLButtonElement>('[data-highlight-delete="0"]')!;
      const popover = container.querySelector<HTMLElement>('[data-highlights-popover]')!;

      // 1st click on Clear all stays armed even when document click listeners run
      clearAllBtn.click();
      flushSync();
      expect(documentClickSpy).toHaveBeenCalledTimes(1);
      expect(onClearAll).not.toHaveBeenCalled();
      expect(clearAllBtn.textContent?.trim()).toBe('Confirm clear?');

      // Clicking another element inside the popover disarms Clear all
      popover.querySelector('span')!.click();
      flushSync();
      expect(clearAllBtn.textContent?.trim()).toBe('Clear all');

      // Re-arm Clear all and confirm on 2nd click
      clearAllBtn.click();
      flushSync();
      expect(clearAllBtn.textContent?.trim()).toBe('Confirm clear?');

      clearAllBtn.click();
      flushSync();
      expect(onClearAll).toHaveBeenCalledTimes(1);
      expect(graphInteraction.selectedHighlightId).toBeNull();
      expect(graphInteraction.anchorFrame).toBeNull();

      // 1st click on Delete stays armed after document click listeners run, 2nd click deletes
      deleteBtn.click();
      flushSync();
      expect(onRemoveRange).not.toHaveBeenCalled();
      expect(deleteBtn.textContent?.trim()).toBe('Confirm');

      deleteBtn.click();
      flushSync();
      expect(onRemoveRange).toHaveBeenCalledTimes(1);
      expect(onRemoveRange).toHaveBeenCalledWith(0);
    } finally {
      document.removeEventListener('click', documentClickSpy, true);
    }
  });

  it('defaults Local scope to originDatasetId when present in datasets and falls back to first dataset otherwise', () => {
    const onUpdateRange = vi.fn();
    const ranges: HighlightRange[] = [
      { id: 'hl-origin', start: 100, end: 150, color: '#fbbf24', datasetIds: null, originDatasetId: 'ds-2' },
      { id: 'hl-missing', start: 200, end: 250, color: '#22d3ee', datasetIds: null, originDatasetId: 'ds-deleted' },
    ];

    const container = render(HighlightsPopover, {
      highlightRanges: ranges,
      datasets: makeDatasets(),
      fps: null,
      onZoomToRange: vi.fn(),
      onUpdateRange,
      onRemoveRange: vi.fn(),
      onClearAll: vi.fn(),
    });

    container.querySelector<HTMLButtonElement>('[data-highlights-trigger]')?.click();
    flushSync();

    const scope0 = container.querySelector<HTMLElement>('[data-highlight-scope="0"]')!;
    scope0.querySelector<HTMLButtonElement>('[data-scope-option="local"]')!.click();
    flushSync();
    expect(onUpdateRange).toHaveBeenLastCalledWith(0, { datasetIds: ['ds-2'] });

    const scope1 = container.querySelector<HTMLElement>('[data-highlight-scope="1"]')!;
    scope1.querySelector<HTMLButtonElement>('[data-scope-option="local"]')!.click();
    flushSync();
    expect(onUpdateRange).toHaveBeenLastCalledWith(1, { datasetIds: ['ds-1'] });
  });
});
