import { collectLeafPaneIds, getRootOrientation } from '../layoutTree';
import type {
  AnalyticsReport,
  AnalyticsTab,
  EditorPaneState,
  EditorTab,
  GraphTab,
  LayoutNode,
  PaneOrientation,
  ShareEditorTab,
  ShareEncodeDatasetInput,
  ShareEncodeRequest,
  ShareGraphSettings,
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
  options: BuildShareOptions;
}

export interface HydrateSharePanesInput {
  decodedLayout: ShareWorkspaceLayout | null;
  datasets: WorkspaceDataset[];
  startFrameOffset: number;
  createPaneId: () => string;
  buildGraphTab: (
    dataset: WorkspaceDataset,
    extraDatasetIds?: string[],
    title?: string,
    settings?: ShareGraphSettings | null,
  ) => GraphTab;
  buildAnalyticsTab: (dataset: WorkspaceDataset, title?: string) => AnalyticsTab;
}

export interface HydrateSharePanesResult {
  panes: EditorPaneState[];
  orientation: PaneOrientation;
}

function clampIndex(index: number, length: number): number {
  if (length <= 0) {
    return 0;
  }

  return Math.max(0, Math.min(length - 1, Math.trunc(index)));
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

export function buildShareEncodeRequest(input: BuildShareRequestInput): ShareEncodeRequest {
  const { datasets, panes, layoutTree, paneOrientation, frameCount, startFrameOffset, windowStart, windowEnd, fps } =
    input;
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
        sharePanes.push({
          activeTabIndex,
          tabs: survivingTabs,
        });
      }
    }

    if (sharePanes.length > 0) {
      layout = {
        orientation: getRootOrientation(layoutTree, paneOrientation),
        panes: sharePanes,
      };
    }
  }

  return {
    precision: options.precision,
    startFrameOffset: nextStartFrameOffset,
    fps,
    datasets: encodeDatasets,
    layout,
  };
}

export function hydrateSharePanes(input: HydrateSharePanesInput): HydrateSharePanesResult {
  const { decodedLayout, datasets, startFrameOffset, createPaneId, buildGraphTab, buildAnalyticsTab } = input;
  const hydratedPanes: EditorPaneState[] = [];
  let orientation: PaneOrientation = 'horizontal';

  if (decodedLayout && decodedLayout.panes.length > 0) {
    orientation = decodedLayout.orientation;

    for (const sharePane of decodedLayout.panes) {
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
        } else {
          const dataset = datasets[shareTab.datasetIndex];
          if (dataset) {
            tabs.push(buildAnalyticsTab(dataset, shareTab.title));
          }
        }
      }

      if (tabs.length > 0) {
        const activeIndex = clampIndex(sharePane.activeTabIndex, tabs.length);
        hydratedPanes.push({
          id: createPaneId(),
          tabs,
          activeTabId: tabs[activeIndex]?.id ?? tabs[0].id,
        });
      }
    }
  }

  if (hydratedPanes.length === 0) {
    const defaultTabs = datasets.map((dataset) => buildGraphTab(dataset));
    hydratedPanes.push({
      id: createPaneId(),
      tabs: defaultTabs,
      activeTabId: defaultTabs[0]?.id ?? null,
    });
  }

  return {
    panes: hydratedPanes,
    orientation,
  };
}
