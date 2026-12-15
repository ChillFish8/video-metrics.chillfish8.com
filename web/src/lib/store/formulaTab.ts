import { buildBalancedSplitTree, collectLeafPaneIds, createLeafNode, splitLeafInTree } from '../layoutTree';
import { defaultInvertY } from '../metricScale';
import { pickNonConflictingOklchColor } from '../oklchColor';
import type {
  AnalyticsTab,
  EditorPaneState,
  EditorTab,
  FormulaExpression,
  FormulaTab,
  GraphTab,
  LayoutNode,
  PaneOrientation,
  ShareFormulaExpression,
  ShareGraphSettings,
  WorkspaceDataset,
} from '../types';

export const MAX_FORMULA_EXPRESSIONS = 16;

const HEX_COLOR_PATTERN = /^#(?:[0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/;

export function pickNextFormulaColor(
  existingExpressions: readonly FormulaExpression[],
  datasetColors: readonly string[] = [],
): string {
  const usedColors = existingExpressions.map((entry) => entry.color);
  return pickNonConflictingOklchColor([...usedColors, ...datasetColors]);
}

export function buildGraphTab(
  createTabId: () => string,
  dataset: WorkspaceDataset,
  extraDatasetIds: string[] = [],
  title?: string,
  settings?: ShareGraphSettings | null,
): GraphTab {
  const datasetIds = [dataset.id, ...extraDatasetIds.filter((id) => id !== dataset.id)];
  return {
    id: createTabId(),
    kind: 'graph',
    title: title?.trim() || dataset.name,
    datasetIds,
    invertY: settings?.invertY ?? defaultInvertY(dataset.metric),
    showThreeNorm: settings?.showThreeNorm ?? true,
    showQnorm: settings?.showQnorm ?? false,
    showInfNorm: settings?.showInfNorm ?? false,
    outlierMode: settings?.outlierMode ?? 'markers',
    showShifts: settings?.showShifts ?? true,
    showRollingBaseline: settings?.showRollingBaseline ?? false,
    showReferenceBands: settings?.showReferenceBands ?? false,
    outlierSigma: settings?.outlierSigma ?? dataset.outlierSigma,
  };
}

export function buildAnalyticsTab(createTabId: () => string, dataset: WorkspaceDataset, title?: string): AnalyticsTab {
  return {
    id: createTabId(),
    kind: 'analytics',
    title: title?.trim() || `${dataset.name} Analytics`,
    datasetId: dataset.id,
  };
}

export function buildFormulaTab(
  createTabId: () => string,
  createExprId: () => string,
  title?: string,
  rawExpressions: readonly ShareFormulaExpression[] = [],
  invertY = false,
  datasetColors: readonly string[] = [],
): FormulaTab {
  const usedColors = [...datasetColors];
  const expressions: FormulaExpression[] = [];

  for (const entry of rawExpressions) {
    if (expressions.length >= MAX_FORMULA_EXPRESSIONS) {
      break;
    }

    const rawColor = typeof entry.color === 'string' ? entry.color.trim() : '';
    const color = HEX_COLOR_PATTERN.test(rawColor) ? rawColor : pickNonConflictingOklchColor(usedColors);
    usedColors.push(color);

    expressions.push({
      id: createExprId(),
      expression: entry.expression,
      label: entry.label?.trim() ?? '',
      color,
      visible: entry.visible !== false,
    });
  }

  return {
    id: createTabId(),
    kind: 'formula',
    title: title?.trim() || 'Formula',
    expressions,
    invertY,
  };
}

export function resolveSplitFallbackTab(
  sourcePane: EditorPaneState,
  datasets: readonly WorkspaceDataset[],
  getDatasetById: (datasetId: string) => WorkspaceDataset | undefined,
  createTabId: () => string,
  createExprId: () => string,
): EditorTab | null {
  const onlyTab = sourcePane.tabs[0];
  if (onlyTab) {
    if (onlyTab.kind === 'graph') {
      const dataset = getDatasetById(onlyTab.datasetIds[0]);
      return dataset ? buildAnalyticsTab(createTabId, dataset) : null;
    }

    if (onlyTab.kind === 'analytics') {
      const dataset = getDatasetById(onlyTab.datasetId);
      return dataset ? buildGraphTab(createTabId, dataset) : null;
    }

    if (datasets[0]) {
      return buildGraphTab(createTabId, datasets[0]);
    }

    return buildFormulaTab(createTabId, createExprId);
  }

  return datasets[0] ? buildGraphTab(createTabId, datasets[0]) : null;
}

export function updateGraphTabInPanes(
  panes: readonly EditorPaneState[],
  paneId: string,
  tabId: string,
  patch: Partial<Omit<GraphTab, 'id' | 'kind'>>,
): EditorPaneState[] | null {
  const target = panes.find((pane) => pane.id === paneId)?.tabs.find((tab) => tab.id === tabId);
  if (!target || target.kind !== 'graph') {
    return null;
  }

  return panes.map((pane) =>
    pane.id === paneId
      ? {
          ...pane,
          tabs: pane.tabs.map((tab) => (tab.id === tabId && tab.kind === 'graph' ? { ...tab, ...patch } : tab)),
        }
      : pane,
  );
}

export function updateFormulaTabInPanes(
  panes: readonly EditorPaneState[],
  paneId: string,
  tabId: string,
  patch: Partial<Omit<FormulaTab, 'id' | 'kind'>>,
): EditorPaneState[] | null {
  const target = panes.find((pane) => pane.id === paneId)?.tabs.find((tab) => tab.id === tabId);
  if (!target || target.kind !== 'formula') {
    return null;
  }

  return panes.map((pane) =>
    pane.id === paneId
      ? {
          ...pane,
          tabs: pane.tabs.map((tab) => (tab.id === tabId && tab.kind === 'formula' ? { ...tab, ...patch } : tab)),
        }
      : pane,
  );
}

export function addFormulaExpressionInPanes(
  panes: readonly EditorPaneState[],
  paneId: string,
  tabId: string,
  createExprId: () => string,
  initial: { expression?: string; label?: string } = {},
  datasetColors: readonly string[] = [],
): { panes: EditorPaneState[]; added: FormulaExpression } | null {
  const target = panes.find((pane) => pane.id === paneId)?.tabs.find((tab) => tab.id === tabId);
  if (!target || target.kind !== 'formula' || target.expressions.length >= MAX_FORMULA_EXPRESSIONS) {
    return null;
  }

  const added: FormulaExpression = {
    id: createExprId(),
    expression: initial.expression ?? '',
    label: initial.label ?? '',
    color: pickNextFormulaColor(target.expressions, datasetColors),
    visible: true,
  };

  const nextPanes = panes.map((pane) =>
    pane.id === paneId
      ? {
          ...pane,
          tabs: pane.tabs.map((tab) =>
            tab.id === tabId && tab.kind === 'formula' ? { ...tab, expressions: [...tab.expressions, added] } : tab,
          ),
        }
      : pane,
  );

  return { panes: nextPanes, added };
}

export function updateFormulaExpressionInPanes(
  panes: readonly EditorPaneState[],
  paneId: string,
  tabId: string,
  exprId: string,
  patch: Partial<Omit<FormulaExpression, 'id'>>,
): EditorPaneState[] | null {
  const target = panes.find((pane) => pane.id === paneId)?.tabs.find((tab) => tab.id === tabId);
  if (!target || target.kind !== 'formula') {
    return null;
  }

  if (!target.expressions.some((entry) => entry.id === exprId)) {
    return null;
  }

  return panes.map((pane) =>
    pane.id === paneId
      ? {
          ...pane,
          tabs: pane.tabs.map((tab) =>
            tab.id === tabId && tab.kind === 'formula'
              ? {
                  ...tab,
                  expressions: tab.expressions.map((entry) => (entry.id === exprId ? { ...entry, ...patch } : entry)),
                }
              : tab,
          ),
        }
      : pane,
  );
}

export function removeFormulaExpressionInPanes(
  panes: readonly EditorPaneState[],
  paneId: string,
  tabId: string,
  exprId: string,
): EditorPaneState[] | null {
  const target = panes.find((pane) => pane.id === paneId)?.tabs.find((tab) => tab.id === tabId);
  if (!target || target.kind !== 'formula') {
    return null;
  }

  if (!target.expressions.some((entry) => entry.id === exprId)) {
    return null;
  }

  return panes.map((pane) =>
    pane.id === paneId
      ? {
          ...pane,
          tabs: pane.tabs.map((tab) =>
            tab.id === tabId && tab.kind === 'formula'
              ? {
                  ...tab,
                  expressions: tab.expressions.filter((entry) => entry.id !== exprId),
                }
              : tab,
          ),
        }
      : pane,
  );
}

export function renameTabInPanes(
  panes: readonly EditorPaneState[],
  paneId: string,
  tabId: string,
  title: string,
): EditorPaneState[] | null {
  const trimmed = title.trim();
  if (trimmed.length === 0) return null;

  const existing = panes.find((pane) => pane.id === paneId)?.tabs.find((tab) => tab.id === tabId);
  if (!existing || existing.title === trimmed) return null;

  return panes.map((pane) =>
    pane.id === paneId
      ? { ...pane, tabs: pane.tabs.map((tab) => (tab.id === tabId ? { ...tab, title: trimmed } : tab)) }
      : pane,
  );
}

export function insertTabIntoPanes(input: {
  panes: readonly EditorPaneState[];
  layoutTree: LayoutNode | null;
  activePane: EditorPaneState | null;
  paneOrientation: PaneOrientation;
  tab: EditorTab;
  paneId?: string;
  splitOrientation?: PaneOrientation;
  maxPanes: number;
  createPaneId: () => string;
  createSplitId: () => string;
  ensureActivePane: () => EditorPaneState;
}): {
  panes: EditorPaneState[];
  layoutTree: LayoutNode | null;
  paneOrientation: PaneOrientation;
  activePaneId: string;
} {
  const { panes, layoutTree, activePane, paneOrientation, tab, paneId, splitOrientation, maxPanes } = input;
  if (splitOrientation && panes.length < maxPanes) {
    const anchorPane = (paneId ? panes.find((pane) => pane.id === paneId) : undefined) ?? activePane;
    if (anchorPane !== null) {
      const newPane: EditorPaneState = { id: input.createPaneId(), tabs: [tab], activeTabId: tab.id };
      const baseTree = layoutTree ?? createLeafNode(anchorPane.id);
      const nextTree = splitLeafInTree(
        baseTree,
        anchorPane.id,
        newPane.id,
        splitOrientation,
        'after',
        input.createSplitId(),
      );
      const paneMap = new Map(panes.map((pane) => [pane.id, pane]));
      paneMap.set(newPane.id, newPane);
      const orderedPanes = collectLeafPaneIds(nextTree)
        .map((id) => paneMap.get(id))
        .filter((pane): pane is EditorPaneState => pane !== undefined);
      return {
        panes: orderedPanes,
        layoutTree: nextTree,
        paneOrientation: splitOrientation,
        activePaneId: newPane.id,
      };
    }
  }

  const targetPane = (paneId ? panes.find((pane) => pane.id === paneId) : undefined) ?? input.ensureActivePane();
  const currentPanes = panes.some((pane) => pane.id === targetPane.id) ? panes : [targetPane];
  const nextPanes = currentPanes.map((pane) =>
    pane.id === targetPane.id ? { ...pane, tabs: [...pane.tabs, tab], activeTabId: tab.id } : pane,
  );

  return {
    panes: nextPanes,
    layoutTree: layoutTree ?? createLeafNode(targetPane.id),
    paneOrientation,
    activePaneId: targetPane.id,
  };
}

export function ensureActivePaneInWorkspace(input: {
  panes: EditorPaneState[];
  layoutTree: LayoutNode | null;
  activePane: EditorPaneState | null;
  paneOrientation: PaneOrientation;
  createPaneId: () => string;
  createSplitId: () => string;
}): { pane: EditorPaneState; panes: EditorPaneState[]; layoutTree: LayoutNode | null; activePaneId: string } {
  if (input.activePane !== null) {
    const layoutTree =
      input.layoutTree ??
      buildBalancedSplitTree(
        input.panes.map((pane) => pane.id),
        input.paneOrientation,
        input.createSplitId,
      );
    return {
      pane: input.activePane,
      panes: input.panes,
      layoutTree,
      activePaneId: input.activePane.id,
    };
  }

  const pane: EditorPaneState = { id: input.createPaneId(), tabs: [], activeTabId: null };
  return {
    pane,
    panes: [pane],
    layoutTree: createLeafNode(pane.id),
    activePaneId: pane.id,
  };
}
