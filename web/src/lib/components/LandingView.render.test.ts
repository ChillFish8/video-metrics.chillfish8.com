// @vitest-environment jsdom
import { createRawSnippet, flushSync, mount, tick, unmount, type Component } from 'svelte';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { generateSampleDatasets } from '../sampleData';
import { formatSmartTimestamp } from '../storage/sessionsDb';
import HeaderBar from './HeaderBar.svelte';
import LandingView from './LandingView.svelte';
import { FFVSHIP_EXAMPLES } from './UsageExamples.svelte';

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

describe('LandingView', () => {
  it('renders centered Video Metrics branding, wide layout, dropzone, and neutral FFVship usage examples', () => {
    const onFiles = vi.fn();
    const container = render(LandingView, { onFiles });

    const main = container.querySelector('main[data-landing-view]');
    expect(main?.className).toContain('max-w-6xl');

    const hero = container.querySelector('[data-landing-hero]');
    expect(hero?.className).toContain('text-center');
    expect(hero?.className).toContain('items-center');

    const heading = container.querySelector('h1');
    expect(heading?.textContent?.trim()).toBe('Video Metrics');

    const description = hero?.querySelector('[data-landing-description]');
    const normalizedDescription = description?.textContent?.replace(/\s+/g, ' ').trim();
    expect(normalizedDescription).toBe(
      'Easily inspect and share SSIMULACRA2, Butteraugli, and CVVDP metrics comparing two clips using FFVship.',
    );

    const ffvshipRepoLink = description?.querySelector('a') as HTMLAnchorElement | null;
    expect(ffvshipRepoLink).not.toBeNull();
    expect(ffvshipRepoLink?.textContent?.trim()).toBe('FFVship');
    expect(ffvshipRepoLink?.getAttribute('href')).toBe('https://codeberg.org/Line-fr/Vship/src/branch/main');
    expect(ffvshipRepoLink?.getAttribute('target')).toBe('_blank');
    expect(ffvshipRepoLink?.getAttribute('rel')).toBe('noopener noreferrer');

    expect(container.textContent).not.toContain('video-metrics.chillfish8.com');
    expect(container.textContent).not.toContain('100% client-side');
    expect(container.textContent).not.toContain('zero uploads');

    const downloadBar = container.querySelector('[data-ffvship-download]');
    expect(downloadBar).not.toBeNull();

    const downloadLink = downloadBar?.querySelector('a') as HTMLAnchorElement | null;
    expect(downloadLink).not.toBeNull();
    expect(downloadLink?.getAttribute('href')).toBe('https://codeberg.org/Line-fr/Vship/releases');
    expect(downloadLink?.getAttribute('target')).toBe('_blank');
    expect(downloadLink?.getAttribute('rel')).toBe('noopener noreferrer');

    const firstExampleCard = container.querySelector(`[data-example="${FFVSHIP_EXAMPLES[0].id}"]`);
    expect(firstExampleCard).not.toBeNull();
    expect(
      downloadBar &&
        firstExampleCard &&
        Boolean(downloadBar.compareDocumentPosition(firstExampleCard) & Node.DOCUMENT_POSITION_FOLLOWING),
    ).toBe(true);

    const dropzone = container.querySelector('[data-dropzone]');
    expect(dropzone).not.toBeNull();

    const fileInput = dropzone?.querySelector('input[type="file"]') as HTMLInputElement | null;
    expect(fileInput).not.toBeNull();
    expect(fileInput?.multiple).toBe(true);
    expect(fileInput?.accept).toContain('.json');
    expect(fileInput?.accept).toContain('.zip');

    const demoButton = Array.from(container.querySelectorAll('button')).find((button) =>
      button.textContent?.includes('Load demo clip'),
    );
    expect(demoButton).toBeDefined();
    expect(demoButton?.querySelector('svg')).toBeNull();

    for (const example of FFVSHIP_EXAMPLES) {
      const card = container.querySelector(`[data-example="${example.id}"]`);
      expect(card).not.toBeNull();
      expect(card?.textContent).toContain(example.label);
      expect(card?.textContent).toContain(example.command);

      const badge = card?.querySelector('[data-badge]');
      expect(badge?.getAttribute('data-badge')).toBe('neutral');
    }
  });

  it('dispatches onFiles on drop and loads demo clip when clicked', () => {
    const onFiles = vi.fn();
    const container = render(LandingView, { onFiles });

    const dropzone = container.querySelector('[data-dropzone]') as HTMLElement;
    const droppedFile = new File(['[[85.5],[86.1]]'], 'clip-ssimu2.json', { type: 'application/json' });

    const dropEvent = new Event('drop', { bubbles: true, cancelable: true });
    Object.defineProperty(dropEvent, 'dataTransfer', {
      value: { files: [droppedFile] },
    });
    dropzone.dispatchEvent(dropEvent);

    expect(onFiles).toHaveBeenCalledTimes(1);
    expect(onFiles.mock.calls[0][0]).toEqual([droppedFile]);

    const buttons = Array.from(container.querySelectorAll('button'));
    const demoButton = buttons.find((button) => button.textContent?.includes('Load demo clip'));
    expect(demoButton).toBeDefined();

    demoButton?.click();
    flushSync();

    expect(onFiles).toHaveBeenCalledTimes(2);
    const demoFiles = onFiles.mock.calls[1][0] as File[];
    expect(demoFiles).toHaveLength(2);
    expect(demoFiles.map((file) => file.name)).toEqual(['demo-ssimu2.json', 'demo-butteraugli.json']);
  });

  it('copies each FFVship CLI example to clipboard', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    });

    const container = render(LandingView, { onFiles: vi.fn() });

    for (const example of FFVSHIP_EXAMPLES) {
      const copyButton = container.querySelector(
        `button[aria-label="Copy ${example.label} command"]`,
      ) as HTMLButtonElement | null;
      expect(copyButton).not.toBeNull();

      copyButton?.click();
      await Promise.resolve();
      await tick();

      expect(writeText).toHaveBeenCalledWith(example.command);
      expect(copyButton?.textContent).toContain('Copied');
    }

    expect(writeText).toHaveBeenCalledTimes(3);
  });

  it('shows dismissible error banner when error prop is provided', () => {
    const onDismissError = vi.fn();
    const container = render(LandingView, {
      error: 'Invalid shared snapshot payload.',
      onDismissError,
      onFiles: vi.fn(),
    });

    const banner = container.querySelector('[data-banner="error"]');
    expect(banner?.textContent).toContain('Invalid shared snapshot payload.');

    const dismissButton = banner?.querySelector('button[aria-label="Dismiss error"]') as HTMLButtonElement | null;
    expect(dismissButton).not.toBeNull();
    dismissButton?.click();
    expect(onDismissError).toHaveBeenCalledTimes(1);
  });

  it('hides saved sessions section when empty and renders clean created/last-used timestamps with controls', () => {
    const emptyContainer = render(LandingView, { onFiles: vi.fn(), savedSessions: [] });
    expect(emptyContainer.querySelector('[data-saved-sessions]')).toBeNull();

    const now = Date.now();
    const createdAtOne = now - 3 * 3_600_000;
    const lastUsedAtOne = now - 5 * 60_000;
    const createdAtTwo = now - 45 * 86_400_000;
    const lastUsedAtTwo = now - 20_000;

    const onLoadSession = vi.fn();
    const onDeleteSession = vi.fn();
    const sessions = [
      {
        id: 'sess-1',
        name: 'AV1 CRF 28 Sweep',
        savedAt: createdAtOne,
        createdAt: createdAtOne,
        lastUsedAt: lastUsedAtOne,
        datasetCount: 2,
        frameCount: 480,
        approxBytes: 12_288,
      },
      {
        id: 'sess-2',
        name: 'Single Clip Check',
        savedAt: createdAtTwo,
        createdAt: createdAtTwo,
        lastUsedAt: lastUsedAtTwo,
        datasetCount: 1,
        frameCount: 240,
        approxBytes: 2_048,
      },
    ];

    const container = render(LandingView, {
      onFiles: vi.fn(),
      savedSessions: sessions,
      onLoadSession,
      onDeleteSession,
    });

    const section = container.querySelector('[data-saved-sessions]');
    expect(section).not.toBeNull();
    const normalizedText = section?.textContent?.replace(/\s+/g, ' ').trim();
    expect(normalizedText).toContain('Saved Sessions');
    expect(normalizedText).toContain('AV1 CRF 28 Sweep');
    expect(normalizedText).toContain('Single Clip Check');

    // Old metadata clutter must not appear on the landing page.
    expect(normalizedText).not.toContain('2 datasets');
    expect(normalizedText).not.toContain('480f');
    expect(normalizedText).not.toContain('12.0 KB');
    expect(normalizedText).not.toContain('1 dataset');

    const createdElOne = section?.querySelector('[data-session-created="sess-1"]');
    const lastUsedElOne = section?.querySelector('[data-session-last-used="sess-1"]');
    expect(createdElOne?.textContent?.trim()).toBe(`Created ${formatSmartTimestamp(createdAtOne, now).label}`);
    expect(createdElOne?.getAttribute('aria-label')).toBe(formatSmartTimestamp(createdAtOne, now).full);
    expect(createdElOne?.hasAttribute('title')).toBe(false);
    expect(lastUsedElOne?.textContent?.trim()).toBe(`Last used ${formatSmartTimestamp(lastUsedAtOne, now).label}`);
    expect(lastUsedElOne?.getAttribute('aria-label')).toBe(formatSmartTimestamp(lastUsedAtOne, now).full);
    expect(lastUsedElOne?.hasAttribute('title')).toBe(false);

    const createdElTwo = section?.querySelector('[data-session-created="sess-2"]');
    const lastUsedElTwo = section?.querySelector('[data-session-last-used="sess-2"]');
    expect(createdElTwo?.textContent?.trim()).toBe(`Created ${formatSmartTimestamp(createdAtTwo, now).label}`);
    expect(createdElTwo?.getAttribute('aria-label')).toBe(formatSmartTimestamp(createdAtTwo, now).full);
    expect(createdElTwo?.hasAttribute('title')).toBe(false);
    expect(lastUsedElTwo?.textContent?.trim()).toBe('Last used just now');
    expect(lastUsedElTwo?.getAttribute('aria-label')).toBe(formatSmartTimestamp(lastUsedAtTwo, now).full);
    expect(lastUsedElTwo?.hasAttribute('title')).toBe(false);

    const resumeButton = section?.querySelector('[data-resume-session="sess-1"]') as HTMLButtonElement | null;
    expect(resumeButton).not.toBeNull();
    resumeButton?.click();
    expect(onLoadSession).toHaveBeenCalledWith('sess-1');

    const deleteButton = section?.querySelector('[data-delete-session="sess-2"]') as HTMLButtonElement | null;
    expect(deleteButton).not.toBeNull();
    deleteButton?.click();
    expect(onDeleteSession).toHaveBeenCalledWith('sess-2');
  });

  it('caps saved sessions at 4 with Show all toggle and supports live search filtering', () => {
    const now = Date.now();
    const sessions = Array.from({ length: 6 }, (_, index) => ({
      id: `sess-${index + 1}`,
      name: index === 4 ? 'Special Butteraugli Run' : `Encode Sweep ${index + 1}`,
      savedAt: now - index * 60_000,
      createdAt: now - index * 60_000,
      lastUsedAt: now - index * 30_000,
      datasetCount: 2,
      frameCount: 480,
      approxBytes: 4096,
    }));

    const container = render(LandingView, {
      onFiles: vi.fn(),
      savedSessions: sessions,
      onLoadSession: vi.fn(),
      onDeleteSession: vi.fn(),
    });

    expect(container.querySelectorAll('[data-landing-session-item]')).toHaveLength(4);
    const toggleBtn = container.querySelector<HTMLButtonElement>('[data-toggle-all-sessions]');
    expect(toggleBtn?.textContent?.trim()).toBe('Show all (6)');

    toggleBtn?.click();
    flushSync();
    expect(container.querySelectorAll('[data-landing-session-item]')).toHaveLength(6);
    expect(toggleBtn?.textContent?.trim()).toBe('Show fewer');

    toggleBtn?.click();
    flushSync();
    expect(container.querySelectorAll('[data-landing-session-item]')).toHaveLength(4);

    const searchInput = container.querySelector<HTMLInputElement>('[data-session-search]')!;
    expect(searchInput).not.toBeNull();
    searchInput.value = 'butteraugli';
    searchInput.dispatchEvent(new Event('input', { bubbles: true }));
    flushSync();

    expect(container.querySelectorAll('[data-landing-session-item]')).toHaveLength(1);
    expect(container.querySelector('[data-landing-session-item="sess-5"]')).not.toBeNull();

    searchInput.value = 'nonexistent-query';
    searchInput.dispatchEvent(new Event('input', { bubbles: true }));
    flushSync();

    expect(container.querySelectorAll('[data-landing-session-item]')).toHaveLength(0);
    expect(container.querySelector('[data-session-search-empty]')?.textContent).toContain('No matching sessions');

    container.querySelector<HTMLButtonElement>('[data-session-search-clear]')?.click();
    flushSync();
    expect(container.querySelectorAll('[data-landing-session-item]')).toHaveLength(4);
  });
});

describe('HeaderBar', () => {
  it('renders minimal header in landing mode', () => {
    const container = render(HeaderBar, { mode: 'landing' });

    const header = container.querySelector('header');
    expect(header?.getAttribute('data-header-mode')).toBe('landing');
    expect(header?.textContent).toContain('Video Metrics');
    expect(header?.textContent).not.toContain('chillfish8.com');
    expect(header?.textContent).not.toContain('100% client-side');
    expect(header?.querySelector('select[aria-label="Timecode FPS"]')).toBeNull();
  });

  it('renders dataset controls, callbacks, datasetsSlot, sessionsSlot, and shareSlot in dashboard mode', () => {
    const onFpsChange = vi.fn();
    const datasetsSlot = createRawSnippet(() => ({
      render: () => '<button data-datasets-trigger>Datasets</button>',
    }));
    const sessionsSlot = createRawSnippet(() => ({
      render: () => '<button data-sessions-trigger>Sessions</button>',
    }));
    const shareSlot = createRawSnippet(() => ({
      render: () => '<button data-share-trigger>Share Link</button>',
    }));

    const container = render(HeaderBar, {
      mode: 'dashboard',
      datasetCount: 3,
      fps: 24,
      onFpsChange,
      datasetsSlot,
      sessionsSlot,
      shareSlot,
    });

    const header = container.querySelector('header');
    expect(header?.getAttribute('data-header-mode')).toBe('dashboard');
    expect(header?.querySelector('[data-dataset-count]')).toBeNull();
    expect(header?.querySelector('[data-datasets-trigger]')?.textContent).toBe('Datasets');
    expect(header?.querySelector('[data-sessions-trigger]')?.textContent).toBe('Sessions');
    expect(header?.querySelector('[data-share-trigger]')?.textContent).toBe('Share Link');

    const fpsSelect = header?.querySelector('select[aria-label="Timecode FPS"]') as HTMLSelectElement | null;
    expect(fpsSelect?.value).toBe('24');

    if (fpsSelect) {
      fpsSelect.value = '60';
      fpsSelect.dispatchEvent(new Event('change', { bubbles: true }));
      expect(onFpsChange).toHaveBeenCalledWith(60);

      fpsSelect.value = '';
      fpsSelect.dispatchEvent(new Event('change', { bubbles: true }));
      expect(onFpsChange).toHaveBeenCalledWith(null);
    }

    const buttons = Array.from(header?.querySelectorAll('button') ?? []);
    const syncButton = buttons.find((button) => button.textContent?.includes('Sync Zoom'));
    expect(syncButton).toBeUndefined();
  });
});

describe('sampleData', () => {
  it('generates valid SSIMU2 and Butteraugli FFVship JSON with cadence, outliers, and scene shift', () => {
    const datasets = generateSampleDatasets();
    expect(datasets).toHaveLength(2);

    const ssimu2Rows = JSON.parse(datasets[0].raw) as number[][];
    const butterRows = JSON.parse(datasets[1].raw) as number[][];

    expect(ssimu2Rows).toHaveLength(480);
    expect(butterRows).toHaveLength(480);

    for (const row of ssimu2Rows) {
      expect(row).toHaveLength(1);
      expect(Number.isFinite(row[0])).toBe(true);
    }

    for (const row of butterRows) {
      expect(row).toHaveLength(3);
      expect(row[0]).toBeGreaterThanOrEqual(row[1]);
      expect(row[2]).toBeGreaterThanOrEqual(row[0]);
    }

    // Scene shift around frame 240: first half mean is clearly higher than second half mean.
    const firstHalfMean = ssimu2Rows.slice(0, 240).reduce((acc, row) => acc + row[0], 0) / 240;
    const secondHalfMean = ssimu2Rows.slice(240).reduce((acc, row) => acc + row[0], 0) / 240;
    expect(firstHalfMean - secondHalfMean).toBeGreaterThan(5);

    // 16-frame cadence: phase 0 mean clearly exceeds phase 8 mean.
    const phase0 = ssimu2Rows.filter((_, index) => index % 16 === 0);
    const phase8 = ssimu2Rows.filter((_, index) => index % 16 === 8);
    const phase0Mean = phase0.reduce((acc, row) => acc + row[0], 0) / phase0.length;
    const phase8Mean = phase8.reduce((acc, row) => acc + row[0], 0) / phase8.length;
    expect(phase0Mean - phase8Mean).toBeGreaterThan(2);

    // Outlier dip at frame 73 compared to immediate neighbors.
    expect(ssimu2Rows[72][0] - ssimu2Rows[73][0]).toBeGreaterThan(6);
    expect(butterRows[73][1] - butterRows[72][1]).toBeGreaterThan(1);
  });
});
