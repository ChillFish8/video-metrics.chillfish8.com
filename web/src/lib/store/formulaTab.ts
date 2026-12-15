import {
  buildBalancedSplitTree,
  closeTabInLayout,
  collectLeafPaneIds,
  createLeafNode,
  getRootOrientation,
  removeLeafFromTree,
  splitLeafInTree,
  type PaneLayoutMutationResult,
} from '../layoutTree';
import { defaultInvertY } from '../metricScale';
import { pickNonConflictingOklchColor } from '../oklchColor';
import type {
  AnalyticsTab,
  EditorPaneState,
  EditorTab,
  FormulaEditorTab,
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

export function buildFormulaEditorTab(createTabId: () => string, formulaTab: FormulaTab): FormulaEditorTab {
  return {
    id: createTabId(),
    kind: 'formula-editor',
    title: `${formulaTab.title} Expressions`,
    formulaTabId: formulaTab.id,
  };
}

export function findFormulaTabById(
  panes: readonly EditorPaneState[],
  formulaTabId: string,
): { pane: EditorPaneState; tab: FormulaTab } | null {
  for (const pane of panes) {
    for (const tab of pane.tabs) {
      if (tab.kind === 'formula' && tab.id === formulaTabId) {
        return { pane, tab };
      }
    }
  }

  return null;
}

export function findFormulaEditorTabFor(
  panes: readonly EditorPaneState[],
  formulaTabId: string,
): { pane: EditorPaneState; tab: FormulaEditorTab } | null {
  for (const pane of panes) {
    for (const tab of pane.tabs) {
      if (tab.kind === 'formula-editor' && tab.formulaTabId === formulaTabId) {
        return { pane, tab };
      }
    }
  }

  return null;
}

function resolveFormulaTargetPane(
  panes: readonly EditorPaneState[],
  paneId: string,
  tabId: string,
): { paneId: string; tab: FormulaTab } | null {
  const direct = panes.find((pane) => pane.id === paneId)?.tabs.find((tab) => tab.id === tabId);
  if (direct && direct.kind === 'formula') {
    return { paneId, tab: direct };
  }

  const found = findFormulaTabById(panes, tabId);
  return found !== null ? { paneId: found.pane.id, tab: found.tab } : null;
}

export function updateFormulaTabInPanes(
  panes: readonly EditorPaneState[],
  paneId: string,
  tabId: string,
  patch: Partial<Omit<FormulaTab, 'id' | 'kind'>>,
): EditorPaneState[] | null {
  const resolved = resolveFormulaTargetPane(panes, paneId, tabId);
  if (resolved === null) {
    return null;
  }

  return panes.map((pane) =>
    pane.id === resolved.paneId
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
  const resolved = resolveFormulaTargetPane(panes, paneId, tabId);
  if (resolved === null || resolved.tab.expressions.length >= MAX_FORMULA_EXPRESSIONS) {
    return null;
  }

  const added: FormulaExpression = {
    id: createExprId(),
    expression: initial.expression ?? '',
    label: initial.label ?? '',
    color: pickNextFormulaColor(resolved.tab.expressions, datasetColors),
    visible: true,
  };

  const nextPanes = panes.map((pane) =>
    pane.id === resolved.paneId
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
  const resolved = resolveFormulaTargetPane(panes, paneId, tabId);
  if (resolved === null) {
    return null;
  }

  if (!resolved.tab.expressions.some((entry) => entry.id === exprId)) {
    return null;
  }

  return panes.map((pane) =>
    pane.id === resolved.paneId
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
  const resolved = resolveFormulaTargetPane(panes, paneId, tabId);
  if (resolved === null) {
    return null;
  }

  if (!resolved.tab.expressions.some((entry) => entry.id === exprId)) {
    return null;
  }

  return panes.map((pane) =>
    pane.id === resolved.paneId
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

export function reorderFormulaExpressionsInPanes(
  panes: readonly EditorPaneState[],
  paneId: string,
  tabId: string,
  fromIndex: number,
  toIndex: number,
): EditorPaneState[] | null {
  const resolved = resolveFormulaTargetPane(panes, paneId, tabId);
  if (resolved === null || resolved.tab.expressions.length <= 1) {
    return null;
  }

  const maxIdx = resolved.tab.expressions.length - 1;
  const from = Math.max(0, Math.min(maxIdx, Math.trunc(fromIndex)));
  const to = Math.max(0, Math.min(maxIdx, Math.trunc(toIndex)));
  if (from === to) {
    return null;
  }

  const nextExpressions = resolved.tab.expressions.slice();
  const [moved] = nextExpressions.splice(from, 1);
  nextExpressions.splice(to, 0, moved);

  return panes.map((pane) =>
    pane.id === resolved.paneId
      ? {
          ...pane,
          tabs: pane.tabs.map((tab) =>
            tab.id === tabId && tab.kind === 'formula' ? { ...tab, expressions: nextExpressions } : tab,
          ),
        }
      : pane,
  );
}

export function pruneOrphanFormulaEditorTabsInLayout(state: PaneLayoutMutationResult): PaneLayoutMutationResult {
  const survivingFormulaIds = new Set<string>();
  for (const pane of state.panes) {
    for (const tab of pane.tabs) {
      if (tab.kind === 'formula') {
        survivingFormulaIds.add(tab.id);
      }
    }
  }

  let current = state;
  let removedAny = true;
  while (removedAny) {
    removedAny = false;
    for (const pane of current.panes) {
      const orphan = pane.tabs.find(
        (tab) => tab.kind === 'formula-editor' && !survivingFormulaIds.has(tab.formulaTabId),
      );
      if (orphan) {
        const next = closeTabInLayout({
          panes: current.panes,
          layoutTree: current.layoutTree,
          paneOrientation: current.paneOrientation,
          activePaneId: current.activePaneId,
          paneId: pane.id,
          tabId: orphan.id,
        });
        if (next !== null) {
          current = next;
          removedAny = true;
          break;
        }
      }
    }
  }

  return current;
}

export function detachFormulaEditorInWorkspace(input: {
  panes: readonly EditorPaneState[];
  layoutTree: LayoutNode | null;
  activePane: EditorPaneState | null;
  paneOrientation: PaneOrientation;
  formulaTabId: string;
  sourcePaneId: string;
  maxPanes: number;
  createTabId: () => string;
  createPaneId: () => string;
  createSplitId: () => string;
  ensureActivePane: () => EditorPaneState;
}):
  | { kind: 'focus'; paneId: string; tab: FormulaEditorTab }
  | { kind: 'created'; tab: FormulaEditorTab; mutation: PaneLayoutMutationResult }
  | null {
  const formulaEntry = findFormulaTabById(input.panes, input.formulaTabId);
  if (formulaEntry === null) {
    return null;
  }

  const existing = findFormulaEditorTabFor(input.panes, input.formulaTabId);
  if (existing !== null) {
    return { kind: 'focus', paneId: existing.pane.id, tab: existing.tab };
  }

  const tab = buildFormulaEditorTab(input.createTabId, formulaEntry.tab);
  const mutation = insertTabIntoPanes({
    panes: input.panes,
    layoutTree: input.layoutTree,
    activePane: input.activePane,
    paneOrientation: input.paneOrientation,
    tab,
    paneId: input.sourcePaneId,
    splitOrientation: 'horizontal',
    maxPanes: input.maxPanes,
    createPaneId: input.createPaneId,
    createSplitId: input.createSplitId,
    ensureActivePane: input.ensureActivePane,
  });

  return { kind: 'created', tab, mutation };
}

export function closePaneInWorkspace(input: {
  panes: readonly EditorPaneState[];
  layoutTree: LayoutNode | null;
  paneOrientation: PaneOrientation;
  activePaneId: string | null;
  paneId: string;
}): PaneLayoutMutationResult | null {
  if (input.panes.length <= 1) return null;
  const index = input.panes.findIndex((pane) => pane.id === input.paneId);
  if (index === -1) return null;

  const paneMap = new Map(input.panes.filter((pane) => pane.id !== input.paneId).map((pane) => [pane.id, pane]));
  const nextTree = removeLeafFromTree(input.layoutTree, input.paneId);
  const nextPanes = collectLeafPaneIds(nextTree)
    .map((id) => paneMap.get(id))
    .filter((pane): pane is EditorPaneState => pane !== undefined);
  const nextOrientation = getRootOrientation(nextTree, input.paneOrientation);
  const nextActivePaneId =
    input.activePaneId === input.paneId
      ? (nextPanes[Math.min(index, nextPanes.length - 1)]?.id ?? null)
      : input.activePaneId;

  return pruneOrphanFormulaEditorTabsInLayout({
    panes: nextPanes,
    layoutTree: nextTree,
    paneOrientation: nextOrientation,
    activePaneId: nextActivePaneId,
  });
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
