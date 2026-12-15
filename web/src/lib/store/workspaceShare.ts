import { getDatasetColorFamily } from '../echarts';
import {
  buildBalancedSplitTree,
  clampSplitRatio,
  collectLeafPaneIds,
  createLeafNode,
  getRootOrientation,
  removeLeafFromTree,
} from '../layoutTree';
import { pickNonConflictingOklchColor } from '../oklchColor';
import {
  cloneLayoutTree,
  clonePanes,
  maxSnapshotIdSuffix,
  toFloat64Array,
  type SavedSessionSnapshot,
} from '../storage/sessionsDb';
import type { ParsedShareBundle } from '../shareBundle';
import type {
  AnalyticsReport,
  AnalyticsTab,
  EditorPaneState,
  EditorTab,
  FormulaTab,
  GraphTab,
  HighlightRange,
  LayoutNode,
  MetricKind,
  PaneOrientation,
  ParsedDataset,
  ShareBannerInfo,
  ShareBundleQuality,
  ShareDecodeResult,
  ShareEditorTab,
  ShareEncodeDatasetInput,
  ShareEncodeRequest,
  ShareFormulaExpression,
  ShareGraphSettings,
  ShareLayoutNode,
  ShareLayoutPane,
  SharePrecision,
  ShareWorkspaceLayout,
  WorkspaceDataset,
} from '../types';
import { analyzeSeries } from '../wasm/client';

export interface BuildShareOptions {
  precision?: SharePrecision;
  datasetIds?: string[];
  includeLayout?: boolean;
  windowOnly?: boolean;
}

export interface BuildShareRequestInput {
  datasets: WorkspaceDataset[];
  panes: EditorPaneState[];
  layoutTree: LayoutNode | null;
  paneOrientation: PaneOrientation;
  frameCount: number;
  startFrameOffset: number;
  windowStart: number;
  windowEnd: number;
  fps: number | null;
  highlightRanges?: HighlightRange[];
  options: BuildShareOptions;
}

export interface HydrateSharePanesInput {
  decodedLayout: ShareWorkspaceLayout | null;
  datasets: WorkspaceDataset[];
  startFrameOffset: number;
  createPaneId: () => string;
  createSplitId: () => string;
  buildGraphTab: (
    dataset: WorkspaceDataset,
    extraDatasetIds?: string[],
    title?: string,
    settings?: ShareGraphSettings | null,
  ) => GraphTab;
  buildAnalyticsTab: (dataset: WorkspaceDataset, title?: string) => AnalyticsTab;
  buildFormulaTab: (
    title?: string,
    expressions?: readonly ShareFormulaExpression[],
    invertY?: boolean,
    datasetColors?: readonly string[],
  ) => FormulaTab;
}

export interface HydrateSharePanesResult {
  panes: EditorPaneState[];
  layoutTree: LayoutNode | null;
  orientation: PaneOrientation;
}

function clampIndex(index: number, length: number): number {
  if (length <= 0) {
    return 0;
  }

  return Math.max(0, Math.min(length - 1, Math.trunc(index)));
}

export function reorderList<T>(items: T[], fromIndex: number, toIndex: number): T[] {
  if (items.length <= 1) return items;
  const from = clampIndex(fromIndex, items.length);
  const to = clampIndex(toIndex, items.length);
  if (from === to) return items;

  const copy = items.slice();
  const [moved] = copy.splice(from, 1);
  copy.splice(to, 0, moved);
  return copy;
}

export function findPrimaryGraphTab(
  panes: readonly EditorPaneState[],
  datasetId: string,
): { pane: EditorPaneState; tab: GraphTab } | null {
  for (const pane of panes) {
    for (const tab of pane.tabs) {
      if (tab.kind === 'graph' && tab.datasetIds[0] === datasetId) {
        return { pane, tab };
      }
    }
  }

  return null;
}

export function duplicateTabInPanes(
  panes: readonly EditorPaneState[],
  paneId: string,
  tabId: string,
  createTabId: () => string,
  createExprId?: () => string,
): { panes: EditorPaneState[]; duplicated: EditorTab } | null {
  const pane = panes.find((entry) => entry.id === paneId);
  if (!pane) return null;

  const sourceIndex = pane.tabs.findIndex((tab) => tab.id === tabId);
  if (sourceIndex === -1) return null;

  const source = pane.tabs[sourceIndex];
  if (source.kind === 'formula-editor') {
    return null;
  }

  const duplicatedId = createTabId();
  let duplicated: EditorTab;

  if (source.kind === 'graph') {
    duplicated = { ...source, id: duplicatedId, title: `${source.title} copy`, datasetIds: [...source.datasetIds] };
  } else if (source.kind === 'formula') {
    duplicated = {
      ...source,
      id: duplicatedId,
      title: `${source.title} copy`,
      expressions: source.expressions.map((expr, idx) => ({
        ...expr,
        id: createExprId ? createExprId() : `${duplicatedId}-expr-${idx + 1}`,
      })),
    };
  } else {
    duplicated = { ...source, id: duplicatedId, title: `${source.title} copy` };
  }

  const nextTabs = pane.tabs.slice();
  nextTabs.splice(sourceIndex + 1, 0, duplicated);
  return {
    duplicated,
    panes: panes.map((entry) =>
      entry.id === paneId ? { ...entry, tabs: nextTabs, activeTabId: duplicated.id } : entry,
    ),
  };
}

export function toggleOverlayInPanes(
  panes: readonly EditorPaneState[],
  paneId: string,
  tabId: string,
  datasetId: string,
): EditorPaneState[] | null {
  const target = panes.find((pane) => pane.id === paneId)?.tabs.find((tab) => tab.id === tabId);
  if (!target || target.kind !== 'graph' || target.datasetIds[0] === datasetId) return null;

  return panes.map((pane) =>
    pane.id === paneId
      ? {
          ...pane,
          tabs: pane.tabs.map((tab) => {
            if (tab.id !== tabId || tab.kind !== 'graph') return tab;
            const exists = tab.datasetIds.includes(datasetId);
            const nextDatasetIds = exists
              ? tab.datasetIds.filter((id) => id !== datasetId)
              : [...tab.datasetIds, datasetId];
            return { ...tab, datasetIds: nextDatasetIds };
          }),
        }
      : pane,
  );
}

export function offsetReportFrames(report: AnalyticsReport, frameOffset: number): AnalyticsReport {
  if (frameOffset === 0) {
    return report;
  }

  return {
    ...report,
    outliers: report.outliers.map((point) => ({
      ...point,
      frame: point.frame + frameOffset,
    })),
    worstSpans: report.worstSpans.map((span) => ({
      ...span,
      startFrame: span.startFrame + frameOffset,
      endFrame: span.endFrame + frameOffset,
      peakFrame: span.peakFrame + frameOffset,
    })),
    sceneShifts: report.sceneShifts.map((shift) => ({
      ...shift,
      frame: shift.frame + frameOffset,
    })),
  };
}

export function buildShareGraphSettings(tab: GraphTab): ShareGraphSettings {
  return {
    invertY: tab.invertY,
    showRollingBaseline: tab.showRollingBaseline,
    showShifts: tab.showShifts,
    showReferenceBands: tab.showReferenceBands,
    outlierMode: tab.outlierMode,
    outlierSigma: tab.outlierSigma,
    showThreeNorm: tab.showThreeNorm,
    showQnorm: tab.showQnorm,
    showInfNorm: tab.showInfNorm,
  };
}

function resolveOrderedPanes(panes: EditorPaneState[], layoutTree: LayoutNode | null): EditorPaneState[] {
  if (layoutTree === null) {
    return panes;
  }

  const paneById = new Map(panes.map((pane) => [pane.id, pane]));
  const ordered = collectLeafPaneIds(layoutTree)
    .map((id) => paneById.get(id))
    .filter((pane): pane is EditorPaneState => pane !== undefined);

  return ordered.length > 0 ? ordered : panes;
}

const MAX_HIGHLIGHT_RANGES = 32;

export function normalizeHighlightRanges(
  ranges: readonly HighlightRange[] | undefined,
  clipGlobalStart?: number,
  clipGlobalEnd?: number,
): HighlightRange[] {
  if (!ranges || ranges.length === 0) {
    return [];
  }

  const normalized: HighlightRange[] = [];
  for (const range of ranges) {
    if (!Number.isFinite(range.start) || !Number.isFinite(range.end)) {
      continue;
    }

    let start = Math.max(0, Math.trunc(Math.min(range.start, range.end)));
    let end = Math.max(start, Math.trunc(Math.max(range.start, range.end)));

    if (clipGlobalStart !== undefined && clipGlobalEnd !== undefined) {
      if (end < clipGlobalStart || start > clipGlobalEnd) {
        continue;
      }
      start = Math.max(start, clipGlobalStart);
      end = Math.min(end, clipGlobalEnd);
    }

    const entry: HighlightRange = { start, end };
    if (typeof range.id === 'string' && range.id.trim().length > 0) {
      entry.id = range.id.trim();
    }
    if (typeof range.color === 'string' && range.color.trim().length > 0) {
      entry.color = range.color.trim();
    }
    if (Array.isArray(range.datasetIds)) {
      entry.datasetIds = range.datasetIds.filter((id): id is string => typeof id === 'string' && id.length > 0);
    } else if (range.datasetIds === null) {
      entry.datasetIds = null;
    }
    if (typeof range.originDatasetId === 'string' && range.originDatasetId.trim().length > 0) {
      entry.originDatasetId = range.originDatasetId.trim();
    }

    normalized.push(entry);
    if (normalized.length >= MAX_HIGHLIGHT_RANGES) {
      break;
    }
  }

  return normalized;
}

export function appendHighlightRange(
  existing: readonly HighlightRange[],
  range: HighlightRange,
  createId: () => string,
  extraUsedColors: readonly string[] = [],
): { ranges: HighlightRange[]; added: HighlightRange | null } {
  if (existing.length >= MAX_HIGHLIGHT_RANGES) {
    return { ranges: [...existing], added: null };
  }

  if (!Number.isFinite(range.start) || !Number.isFinite(range.end)) {
    return { ranges: [...existing], added: null };
  }

  const start = Math.max(0, Math.trunc(Math.min(range.start, range.end)));
  const end = Math.max(start, Math.trunc(Math.max(range.start, range.end)));
  const existingColors = existing
    .map((entry) => entry.color)
    .filter((color): color is string => typeof color === 'string' && color.trim().length > 0);
  const color = range.color?.trim() || pickNonConflictingOklchColor([...existingColors, ...extraUsedColors]);
  const originDatasetId = range.originDatasetId?.trim();
  const added: HighlightRange = {
    id: range.id?.trim() || createId(),
    start,
    end,
    color,
    ...(range.datasetIds !== undefined ? { datasetIds: range.datasetIds ? [...range.datasetIds] : null } : {}),
    ...(originDatasetId ? { originDatasetId } : {}),
  };

  return { ranges: [...existing, added], added };
}

export function patchHighlightRange(
  existing: readonly HighlightRange[],
  index: number,
  patch: Partial<Omit<HighlightRange, 'id'>>,
): HighlightRange[] {
  if (index < 0 || index >= existing.length) {
    return [...existing];
  }

  return existing.map((entry, idx) => {
    if (idx !== index) {
      return entry;
    }

    const rawStart = patch.start ?? entry.start;
    const rawEnd = patch.end ?? entry.end;
    const start = Math.max(0, Math.trunc(Math.min(rawStart, rawEnd)));
    const end = Math.max(start, Math.trunc(Math.max(rawStart, rawEnd)));

    return {
      ...entry,
      ...patch,
      start,
      end,
    };
  });
}

export function buildStackedInitialLayout(
  datasets: readonly WorkspaceDataset[],
  maxPanes: number,
  createPaneId: () => string,
  createSplitId: () => string,
  buildGraphTab: (dataset: WorkspaceDataset) => GraphTab,
): { panes: EditorPaneState[]; layoutTree: LayoutNode; orientation: PaneOrientation; activePaneId: string } {
  const paneLimit = Math.max(1, Math.min(maxPanes, datasets.length));
  const panes: EditorPaneState[] = [];

  for (let i = 0; i < paneLimit; i++) {
    const tab = buildGraphTab(datasets[i]);
    panes.push({
      id: createPaneId(),
      tabs: [tab],
      activeTabId: tab.id,
    });
  }

  for (let i = paneLimit; i < datasets.length; i++) {
    const lastPane = panes[panes.length - 1];
    lastPane.tabs.push(buildGraphTab(datasets[i]));
  }

  const orientation: PaneOrientation = panes.length > 1 ? 'vertical' : 'horizontal';
  const layoutTree =
    panes.length === 1
      ? createLeafNode(panes[0].id)
      : (buildBalancedSplitTree(
          panes.map((pane) => pane.id),
          orientation,
          createSplitId,
        ) ?? createLeafNode(panes[0].id));

  return {
    panes,
    layoutTree,
    orientation,
    activePaneId: panes[0].id,
  };
}

export function pruneDatasetFromWorkspaceState(input: {
  datasetId: string;
  panes: readonly EditorPaneState[];
  layoutTree: LayoutNode | null;
  activePaneId: string | null;
  paneOrientation: PaneOrientation;
  highlightRanges: readonly HighlightRange[];
  createSplitId: () => string;
}): {
  panes: EditorPaneState[];
  layoutTree: LayoutNode | null;
  activePaneId: string | null;
  paneOrientation: PaneOrientation;
  highlightRanges: HighlightRange[];
} {
  const { datasetId, activePaneId, createSplitId } = input;
  const updatedPanes: EditorPaneState[] = input.panes.map((pane) => {
    const nextTabs: EditorTab[] = [];
    for (const tab of pane.tabs) {
      if (tab.kind === 'formula' || tab.kind === 'formula-editor') {
        nextTabs.push(tab);
        continue;
      }

      if (tab.kind === 'analytics') {
        if (tab.datasetId !== datasetId) nextTabs.push(tab);
        continue;
      }

      const nextDatasetIds = tab.datasetIds.filter((id) => id !== datasetId);
      if (nextDatasetIds.length > 0) {
        nextTabs.push({ ...tab, datasetIds: nextDatasetIds });
      }
    }

    const activeStillExists = nextTabs.some((tab) => tab.id === pane.activeTabId);
    return {
      ...pane,
      tabs: nextTabs,
      activeTabId: activeStillExists ? pane.activeTabId : (nextTabs[0]?.id ?? null),
    };
  });

  let nextPanes: EditorPaneState[] = [...input.panes];
  let nextTree = input.layoutTree;
  let nextOrientation = input.paneOrientation;
  let nextActivePaneId = activePaneId;

  const nonEmptyPanes = updatedPanes.filter((pane) => pane.tabs.length > 0);
  if (nonEmptyPanes.length > 0) {
    const paneMap = new Map(updatedPanes.map((pane) => [pane.id, pane]));
    for (const pane of updatedPanes) {
      if (pane.tabs.length === 0) {
        nextTree = removeLeafFromTree(nextTree, pane.id);
        paneMap.delete(pane.id);
      }
    }

    if (nextTree === null) {
      nextTree = buildBalancedSplitTree(
        nonEmptyPanes.map((pane) => pane.id),
        input.paneOrientation,
        createSplitId,
      );
    }

    nextPanes = collectLeafPaneIds(nextTree)
      .map((id) => paneMap.get(id))
      .filter((pane): pane is EditorPaneState => pane !== undefined);
    nextOrientation = getRootOrientation(nextTree, input.paneOrientation);
  } else if (updatedPanes.length > 0) {
    const retained = updatedPanes.find((pane) => pane.id === activePaneId) ?? updatedPanes[0];
    nextTree = createLeafNode(retained.id);
    nextPanes = [retained];
    nextActivePaneId = retained.id;
  }

  if (!nextPanes.some((pane) => pane.id === nextActivePaneId)) {
    nextActivePaneId = nextPanes[0]?.id ?? null;
  }

  const nextHighlights = input.highlightRanges.map((range) => {
    if (!Array.isArray(range.datasetIds)) {
      return range;
    }

    const remaining = range.datasetIds.filter((id) => id !== datasetId);
    return { ...range, datasetIds: remaining.length > 0 ? remaining : null };
  });

  return {
    panes: nextPanes,
    layoutTree: nextTree,
    activePaneId: nextActivePaneId,
    paneOrientation: nextOrientation,
    highlightRanges: nextHighlights,
  };
}

function serializeShareLayoutTree(
  node: LayoutNode | null,
  paneIndexById: ReadonlyMap<string, number>,
): ShareLayoutNode | null {
  if (node === null) {
    return null;
  }

  if (node.kind === 'leaf') {
    const paneIndex = paneIndexById.get(node.paneId);
    return paneIndex !== undefined ? { kind: 'leaf', paneIndex } : null;
  }

  const first = serializeShareLayoutTree(node.first, paneIndexById);
  const second = serializeShareLayoutTree(node.second, paneIndexById);
  if (first === null) {
    return second;
  }

  if (second === null) {
    return first;
  }

  return {
    kind: 'split',
    orientation: node.orientation,
    ratio: clampSplitRatio(node.ratio),
    first,
    second,
  };
}

function countShareLayoutLeaves(node: ShareLayoutNode): number {
  if (node.kind === 'leaf') {
    return 1;
  }

  return countShareLayoutLeaves(node.first) + countShareLayoutLeaves(node.second);
}

function reconstructLayoutTree(
  node: ShareLayoutNode,
  paneIdByIndex: ReadonlyMap<number, string>,
  createSplitId: () => string,
): LayoutNode | null {
  if (node.kind === 'leaf') {
    const paneId = paneIdByIndex.get(node.paneIndex);
    return paneId !== undefined ? createLeafNode(paneId) : null;
  }

  const first = reconstructLayoutTree(node.first, paneIdByIndex, createSplitId);
  const second = reconstructLayoutTree(node.second, paneIdByIndex, createSplitId);
  if (first === null) {
    return second;
  }

  if (second === null) {
    return first;
  }

  return {
    kind: 'split',
    id: createSplitId(),
    orientation: node.orientation,
    ratio: clampSplitRatio(node.ratio),
    first,
    second,
  };
}

export function buildShareEncodeRequest(input: BuildShareRequestInput): ShareEncodeRequest {
  const {
    datasets,
    panes,
    layoutTree,
    paneOrientation,
    frameCount,
    startFrameOffset,
    windowStart,
    windowEnd,
    fps,
    highlightRanges,
  } = input;
  const { options } = input;

  const selectedDatasets =
    options.datasetIds && options.datasetIds.length > 0
      ? datasets.filter((dataset) => options.datasetIds!.includes(dataset.id))
      : datasets;

  const indexById = new Map<string, number>();
  selectedDatasets.forEach((dataset, index) => {
    indexById.set(dataset.id, index);
  });

  const windowOnly = options.windowOnly === true;
  const sliceStart = windowOnly ? windowStart : 0;
  const sliceEndExclusive = windowOnly ? windowEnd + 1 : frameCount;
  const nextStartFrameOffset = windowOnly ? startFrameOffset + windowStart : startFrameOffset;
  const isZoomed = !windowOnly && frameCount > 0 && (windowStart > 0 || windowEnd < frameCount - 1);
  const clipStart = windowOnly ? nextStartFrameOffset : undefined;
  const clipEnd = windowOnly ? startFrameOffset + windowEnd : undefined;
  const resolvedHighlights = normalizeHighlightRanges(highlightRanges, clipStart, clipEnd);

  const encodeDatasets: ShareEncodeDatasetInput[] = selectedDatasets.map((dataset) => ({
    name: dataset.name,
    metric: dataset.metric,
    qnormExp: dataset.qnormExp,
    primary: windowOnly ? dataset.primary.subarray(sliceStart, sliceEndExclusive) : dataset.primary,
    qnorm:
      dataset.qnorm !== null
        ? windowOnly
          ? dataset.qnorm.subarray(sliceStart, sliceEndExclusive)
          : dataset.qnorm
        : null,
    infNorm:
      dataset.infNorm !== null
        ? windowOnly
          ? dataset.infNorm.subarray(sliceStart, sliceEndExclusive)
          : dataset.infNorm
        : null,
  }));

  let layout: ShareWorkspaceLayout | undefined;
  const orderedPanes = resolveOrderedPanes(panes, layoutTree);

  if (options.includeLayout !== false && orderedPanes.length > 0) {
    const sharePanes: ShareLayoutPane[] = [];
    const paneIndexById = new Map<string, number>();

    for (const pane of orderedPanes) {
      const survivingTabs: ShareEditorTab[] = [];
      let activeTabIndex = 0;

      for (const tab of pane.tabs) {
        if (tab.kind === 'graph') {
          const indices = tab.datasetIds
            .map((id) => indexById.get(id))
            .filter((idx): idx is number => idx !== undefined);

          if (indices.length > 0) {
            if (tab.id === pane.activeTabId) {
              activeTabIndex = survivingTabs.length;
            }
            survivingTabs.push({
              kind: 'graph',
              title: tab.title,
              datasetIndices: indices,
              settings: buildShareGraphSettings(tab),
            });
          }
        } else if (tab.kind === 'formula') {
          if (tab.id === pane.activeTabId) {
            activeTabIndex = survivingTabs.length;
          }
          survivingTabs.push({
            kind: 'formula',
            title: tab.title,
            invertY: tab.invertY,
            expressions: tab.expressions.map((expr) => ({
              expression: expr.expression,
              label: expr.label.trim().length > 0 ? expr.label : null,
              color: expr.color || null,
              visible: expr.visible,
            })),
          });
        } else if (tab.kind === 'formula-editor') {
          continue;
        } else {
          const datasetIndex = indexById.get(tab.datasetId);
          if (datasetIndex !== undefined) {
            if (tab.id === pane.activeTabId) {
              activeTabIndex = survivingTabs.length;
            }
            survivingTabs.push({
              kind: 'analytics',
              title: tab.title,
              datasetIndex,
            });
          }
        }
      }

      if (survivingTabs.length > 0) {
        paneIndexById.set(pane.id, sharePanes.length);
        sharePanes.push({
          activeTabIndex,
          tabs: survivingTabs,
        });
      }
    }

    if (sharePanes.length > 0) {
      const serializedTree = serializeShareLayoutTree(layoutTree, paneIndexById);
      const validTree =
        serializedTree !== null && countShareLayoutLeaves(serializedTree) === sharePanes.length ? serializedTree : null;
      const rootOrientation =
        validTree !== null && validTree.kind === 'split'
          ? validTree.orientation
          : getRootOrientation(layoutTree, paneOrientation);

      layout = {
        orientation: rootOrientation,
        panes: sharePanes,
        tree: validTree,
      };
    }
  }

  return {
    precision: options.precision,
    startFrameOffset: nextStartFrameOffset,
    fps,
    windowStart: isZoomed ? windowStart : null,
    windowEnd: isZoomed ? windowEnd : null,
    highlightRanges: resolvedHighlights,
    datasets: encodeDatasets,
    layout,
  };
}

export function hydrateSharePanes(input: HydrateSharePanesInput): HydrateSharePanesResult {
  const {
    decodedLayout,
    datasets,
    startFrameOffset,
    createPaneId,
    createSplitId,
    buildGraphTab,
    buildAnalyticsTab,
    buildFormulaTab,
  } = input;
  const hydratedPanes: EditorPaneState[] = [];
  const paneIdByOriginalIndex = new Map<number, string>();
  let orientation: PaneOrientation = 'horizontal';

  if (decodedLayout && decodedLayout.panes.length > 0) {
    orientation = decodedLayout.orientation;

    for (let paneIndex = 0; paneIndex < decodedLayout.panes.length; paneIndex += 1) {
      const sharePane = decodedLayout.panes[paneIndex];
      const tabs: EditorTab[] = [];

      for (const shareTab of sharePane.tabs) {
        if (shareTab.kind === 'graph') {
          const resolved = shareTab.datasetIndices
            .map((index) => datasets[index])
            .filter((entry): entry is WorkspaceDataset => entry !== undefined);

          if (resolved.length > 0) {
            const settings = shareTab.settings ?? null;
            if (settings && Number.isFinite(settings.outlierSigma) && settings.outlierSigma > 0) {
              for (const dataset of resolved) {
                if (dataset.outlierSigma !== settings.outlierSigma) {
                  const rawReport = analyzeSeries(dataset.primary, {
                    metric: dataset.metric,
                    qnorm: dataset.qnorm,
                    infNorm: dataset.infNorm,
                    qnormExp: dataset.qnormExp,
                    outlierSigma: settings.outlierSigma,
                  });
                  dataset.outlierSigma = settings.outlierSigma;
                  dataset.report = offsetReportFrames(rawReport, startFrameOffset);
                }
              }
            }

            const [primary, ...overlays] = resolved;
            const overlayIds = overlays.map((entry) => entry.id);
            tabs.push(buildGraphTab(primary, overlayIds, shareTab.title, settings));
          }
        } else if (shareTab.kind === 'formula') {
          const datasetColors = datasets.map((dataset) => dataset.color);
          tabs.push(buildFormulaTab(shareTab.title, shareTab.expressions, shareTab.invertY, datasetColors));
        } else {
          const dataset = datasets[shareTab.datasetIndex];
          if (dataset) {
            tabs.push(buildAnalyticsTab(dataset, shareTab.title));
          }
        }
      }

      if (tabs.length > 0) {
        const activeIndex = clampIndex(sharePane.activeTabIndex, tabs.length);
        const paneId = createPaneId();
        paneIdByOriginalIndex.set(paneIndex, paneId);
        hydratedPanes.push({
          id: paneId,
          tabs,
          activeTabId: tabs[activeIndex]?.id ?? tabs[0].id,
        });
      }
    }
  }

  if (hydratedPanes.length === 0) {
    const defaultTabs = datasets.map((dataset) => buildGraphTab(dataset));
    const paneId = createPaneId();
    hydratedPanes.push({
      id: paneId,
      tabs: defaultTabs,
      activeTabId: defaultTabs[0]?.id ?? null,
    });
    return {
      panes: hydratedPanes,
      layoutTree: createLeafNode(paneId),
      orientation,
    };
  }

  const decodedTree = decodedLayout?.tree ?? null;
  if (decodedTree !== null) {
    const restoredTree = reconstructLayoutTree(decodedTree, paneIdByOriginalIndex, createSplitId);
    if (restoredTree !== null) {
      const orderedIds = collectLeafPaneIds(restoredTree);
      if (orderedIds.length === hydratedPanes.length) {
        const paneById = new Map(hydratedPanes.map((pane) => [pane.id, pane]));
        const orderedPanes = orderedIds
          .map((id) => paneById.get(id))
          .filter((pane): pane is EditorPaneState => pane !== undefined);

        if (orderedPanes.length === hydratedPanes.length) {
          return {
            panes: orderedPanes,
            layoutTree: restoredTree,
            orientation: getRootOrientation(restoredTree, orientation),
          };
        }
      }
    }
  }

  const fallbackTree = buildBalancedSplitTree(
    hydratedPanes.map((pane) => pane.id),
    orientation,
    createSplitId,
  );

  return {
    panes: hydratedPanes,
    layoutTree: fallbackTree,
    orientation,
  };
}

export interface RestorableDatasetEntry {
  id: string;
  name: string;
  metric: MetricKind;
  metricInferred: boolean;
  frameCount: number;
  qnormExp: number;
  outlierSigma: number;
  primary: Float32Array | Float64Array;
  qnorm: Float32Array | Float64Array | null;
  infNorm: Float32Array | Float64Array | null;
}

export interface HydrateSnapshotInput {
  datasets: RestorableDatasetEntry[];
  layoutTree: LayoutNode | null;
  panes: EditorPaneState[];
  activePaneId: string | null;
  paneOrientation: PaneOrientation;
  startFrameOffset: number;
  windowStart: number;
  windowEnd: number;
  fps: number | null;
  highlightRanges: HighlightRange[];
  fallbackLayout: ShareWorkspaceLayout | null;
  label: string;
  defaultOutlierSigma: number;
  createPaneId: () => string;
  createSplitId: () => string;
  buildGraphTab: (
    dataset: WorkspaceDataset,
    extraDatasetIds?: string[],
    title?: string,
    settings?: ShareGraphSettings | null,
  ) => GraphTab;
  buildAnalyticsTab: (dataset: WorkspaceDataset, title?: string) => AnalyticsTab;
  buildFormulaTab: (
    title?: string,
    expressions?: readonly ShareFormulaExpression[],
    invertY?: boolean,
    datasetColors?: readonly string[],
  ) => FormulaTab;
}

export interface HydrateSnapshotResult {
  datasets: WorkspaceDataset[];
  panes: EditorPaneState[];
  layoutTree: LayoutNode | null;
  activePaneId: string | null;
  paneOrientation: PaneOrientation;
  startFrameOffset: number;
  fps: number | null;
  highlightRanges: HighlightRange[];
  expectedFrameCount: number;
  maxIdSuffix: number;
}

export function hydrateRestoredWorkspace(input: HydrateSnapshotInput): HydrateSnapshotResult {
  if (input.datasets.length === 0) {
    throw new Error(`${input.label} contains no datasets.`);
  }

  const expectedFrameCount = input.datasets[0].frameCount;
  for (const entry of input.datasets) {
    if (entry.frameCount !== expectedFrameCount) {
      throw new Error(
        `${input.label} has mismatched frame counts: expected ${expectedFrameCount}, got ${entry.frameCount}.`,
      );
    }
  }

  const frameOffset = Number.isFinite(input.startFrameOffset) ? Math.max(0, Math.trunc(input.startFrameOffset)) : 0;

  const restoredDatasets: WorkspaceDataset[] = input.datasets.map((entry, index) => {
    const primary = entry.primary instanceof Float64Array ? entry.primary : toFloat64Array(entry.primary);
    const qnorm =
      entry.qnorm === null ? null : entry.qnorm instanceof Float64Array ? entry.qnorm : toFloat64Array(entry.qnorm);
    const infNorm =
      entry.infNorm === null
        ? null
        : entry.infNorm instanceof Float64Array
          ? entry.infNorm
          : toFloat64Array(entry.infNorm);
    const outlierSigma =
      Number.isFinite(entry.outlierSigma) && entry.outlierSigma > 0 ? entry.outlierSigma : input.defaultOutlierSigma;
    const rawReport = analyzeSeries(primary, {
      metric: entry.metric,
      qnorm,
      infNorm,
      qnormExp: entry.qnormExp,
      outlierSigma,
    });
    const report = offsetReportFrames(rawReport, frameOffset);
    const columnCount = 1 + (qnorm !== null ? 1 : 0) + (infNorm !== null ? 1 : 0);

    return {
      id: entry.id,
      name: entry.name,
      metric: entry.metric,
      metricInferred: entry.metricInferred,
      frameCount: primary.length,
      columnCount,
      primary,
      qnorm,
      infNorm,
      qnormExp: entry.qnormExp,
      color: getDatasetColorFamily(index).primary,
      report,
      outlierSigma,
    };
  });

  const maxIdSuffix = maxSnapshotIdSuffix({
    version: 1,
    datasets: restoredDatasets.map((entry) => ({
      id: entry.id,
      name: entry.name,
      filename: entry.name,
      metric: entry.metric,
      metricInferred: entry.metricInferred,
      qnormExp: entry.qnormExp,
      frameCount: entry.frameCount,
      nonFiniteCount: 0,
      outlierSigma: entry.outlierSigma,
      primary: new Float32Array(0),
      qnorm: null,
      infNorm: null,
    })),
    layoutTree: input.layoutTree,
    panes: input.panes,
    activePaneId: input.activePaneId,
    paneOrientation: input.paneOrientation,
    startFrameOffset: frameOffset,
    windowStart: input.windowStart,
    windowEnd: input.windowEnd,
    fps: input.fps,
  });

  let paneOrientation = input.paneOrientation;
  let panes: EditorPaneState[];
  let layoutTree: LayoutNode | null;
  let activePaneId: string | null;

  const clonedPanes = clonePanes(input.panes);
  if (clonedPanes.length > 0) {
    const paneMap = new Map(clonedPanes.map((pane) => [pane.id, pane]));
    layoutTree =
      cloneLayoutTree(input.layoutTree) ??
      buildBalancedSplitTree(
        clonedPanes.map((pane) => pane.id),
        input.paneOrientation,
        input.createSplitId,
      );
    panes = collectLeafPaneIds(layoutTree)
      .map((id) => paneMap.get(id))
      .filter((pane): pane is EditorPaneState => pane !== undefined);
    activePaneId =
      input.activePaneId !== null && panes.some((pane) => pane.id === input.activePaneId)
        ? input.activePaneId
        : (panes[0]?.id ?? null);
  } else if (input.fallbackLayout && input.fallbackLayout.panes.length > 0) {
    const hydrated = hydrateSharePanes({
      decodedLayout: input.fallbackLayout,
      datasets: restoredDatasets,
      startFrameOffset: frameOffset,
      createPaneId: input.createPaneId,
      createSplitId: input.createSplitId,
      buildGraphTab: input.buildGraphTab,
      buildAnalyticsTab: input.buildAnalyticsTab,
      buildFormulaTab: input.buildFormulaTab,
    });
    paneOrientation = hydrated.orientation;
    panes = hydrated.panes;
    layoutTree = hydrated.layoutTree;
    activePaneId = hydrated.panes[0]?.id ?? null;
  } else {
    const defaultTabs = restoredDatasets.map((dataset) => input.buildGraphTab(dataset));
    const paneId = input.createPaneId();
    panes = [{ id: paneId, tabs: defaultTabs, activeTabId: defaultTabs[0]?.id ?? null }];
    layoutTree = createLeafNode(paneId);
    activePaneId = paneId;
  }

  return {
    datasets: restoredDatasets,
    panes,
    layoutTree,
    activePaneId,
    paneOrientation,
    startFrameOffset: frameOffset,
    fps: input.fps !== null && Number.isFinite(input.fps) && input.fps > 0 ? input.fps : null,
    highlightRanges: normalizeHighlightRanges(input.highlightRanges),
    expectedFrameCount,
    maxIdSuffix,
  };
}

export interface HydrateEncodedShareInput {
  decoded: ShareDecodeResult;
  buildDataset: (parsed: ParsedDataset, index: number, frameOffset: number) => WorkspaceDataset;
  createPaneId: () => string;
  createSplitId: () => string;
  buildGraphTab: (
    dataset: WorkspaceDataset,
    extraDatasetIds?: string[],
    title?: string,
    settings?: ShareGraphSettings | null,
  ) => GraphTab;
  buildAnalyticsTab: (dataset: WorkspaceDataset, title?: string) => AnalyticsTab;
  buildFormulaTab: (
    title?: string,
    expressions?: readonly ShareFormulaExpression[],
    invertY?: boolean,
    datasetColors?: readonly string[],
  ) => FormulaTab;
}

export interface HydrateEncodedShareResult {
  datasets: WorkspaceDataset[];
  panes: EditorPaneState[];
  layoutTree: LayoutNode | null;
  activePaneId: string | null;
  paneOrientation: PaneOrientation;
  startFrameOffset: number;
  fps: number | null;
  windowStart: number;
  windowEnd: number;
  highlightRanges: HighlightRange[];
  sharedBanner: ShareBannerInfo;
}

export function hydrateEncodedShareState(input: HydrateEncodedShareInput): HydrateEncodedShareResult {
  const { decoded } = input;
  if (decoded.datasets.length === 0) {
    throw new Error('Shared payload contains no datasets.');
  }

  const expectedFrameCount = decoded.datasets[0].frameCount;
  for (const parsed of decoded.datasets) {
    if (parsed.frameCount !== expectedFrameCount) {
      throw new Error(
        `Shared payload has mismatched frame counts: expected ${expectedFrameCount}, got ${parsed.frameCount}.`,
      );
    }
  }

  const hydratedDatasets = decoded.datasets.map((parsed, index) =>
    input.buildDataset(parsed, index, decoded.startFrameOffset),
  );

  const {
    panes: hydratedPanes,
    layoutTree: hydratedLayoutTree,
    orientation: paneOrientation,
  } = hydrateSharePanes({
    decodedLayout: decoded.layout,
    datasets: hydratedDatasets,
    startFrameOffset: decoded.startFrameOffset,
    createPaneId: input.createPaneId,
    createSplitId: input.createSplitId,
    buildGraphTab: input.buildGraphTab,
    buildAnalyticsTab: input.buildAnalyticsTab,
    buildFormulaTab: input.buildFormulaTab,
  });

  const maxFrame = Math.max(expectedFrameCount - 1, 0);
  const windowStart =
    decoded.windowStart !== null && decoded.windowEnd !== null
      ? Math.max(0, Math.min(maxFrame, Math.trunc(decoded.windowStart)))
      : 0;
  const windowEnd =
    decoded.windowStart !== null && decoded.windowEnd !== null
      ? Math.max(windowStart, Math.min(maxFrame, Math.trunc(decoded.windowEnd)))
      : maxFrame;

  return {
    datasets: hydratedDatasets,
    panes: hydratedPanes,
    layoutTree: hydratedLayoutTree,
    activePaneId: hydratedPanes[0]?.id ?? null,
    paneOrientation,
    startFrameOffset: decoded.startFrameOffset,
    fps: decoded.fps ?? null,
    windowStart,
    windowEnd,
    highlightRanges: normalizeHighlightRanges(decoded.highlightRanges),
    sharedBanner: {
      precision: decoded.precision,
      datasetCount: hydratedDatasets.length,
      startFrameOffset: decoded.startFrameOffset,
      frameCount: expectedFrameCount,
    },
  };
}

export interface RestoredSnapshotSource {
  datasets: RestorableDatasetEntry[];
  layoutTree: LayoutNode | null;
  panes: EditorPaneState[];
  activePaneId: string | null;
  paneOrientation: PaneOrientation;
  startFrameOffset: number;
  windowStart: number;
  windowEnd: number;
  fps: number | null;
  highlightRanges: HighlightRange[];
  bannerPrecision: ShareBundleQuality | null;
  fallbackLayout: ParsedShareBundle['fallbackLayout'];
  label: string;
}

export function buildSessionRestoreSource(snapshot: SavedSessionSnapshot): RestoredSnapshotSource {
  return {
    datasets: snapshot.datasets,
    layoutTree: snapshot.layoutTree,
    panes: snapshot.panes,
    activePaneId: snapshot.activePaneId,
    paneOrientation: snapshot.paneOrientation,
    startFrameOffset: snapshot.startFrameOffset,
    windowStart: snapshot.windowStart,
    windowEnd: snapshot.windowEnd,
    fps: snapshot.fps,
    highlightRanges: [],
    bannerPrecision: null,
    fallbackLayout: null,
    label: 'Saved session',
  };
}

export function buildBundleRestoreSource(bundle: ParsedShareBundle): RestoredSnapshotSource {
  return {
    datasets: bundle.datasets,
    layoutTree: bundle.layoutTree,
    panes: bundle.panes,
    activePaneId: bundle.activePaneId,
    paneOrientation: bundle.paneOrientation,
    startFrameOffset: bundle.startFrameOffset,
    windowStart: bundle.windowStart,
    windowEnd: bundle.windowEnd,
    fps: bundle.fps,
    highlightRanges: bundle.highlightRanges,
    bannerPrecision: bundle.quality,
    fallbackLayout: bundle.fallbackLayout,
    label: 'Workspace bundle',
  };
}
