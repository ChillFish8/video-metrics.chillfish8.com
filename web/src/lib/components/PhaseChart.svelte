<script lang="ts">
  import { buildPhaseOption } from '../chartOption';
  import { echarts, readChartTokens, registerChartTheme, type EChartsType } from '../echarts';
  import type { MetricKind } from '../types';

  interface Props {
    phaseProfile: number[];
    worstPhase: number | null;
    bestPhase: number | null;
    metric: MetricKind;
    heightPx?: number;
    activePhases?: ReadonlyMap<number, string> | Readonly<Record<number, string>>;
    onPhaseClick?: (phase: number) => void;
  }

  let { phaseProfile, worstPhase, bestPhase, metric, heightPx = 140, activePhases, onPhaseClick }: Props = $props();

  let container: HTMLDivElement | undefined = $state();
  let chart: EChartsType | undefined = $state();

  $effect(() => {
    const el = container;
    if (el == null) return;

    const theme = registerChartTheme();
    const instance = echarts.init(el, theme, { renderer: 'canvas' });
    chart = instance;

    const handleClick = (params: { dataIndex?: unknown }) => {
      if (typeof params.dataIndex === 'number' && Number.isFinite(params.dataIndex) && params.dataIndex >= 0) {
        onPhaseClick?.(Math.trunc(params.dataIndex));
      }
    };
    instance.on('click', handleClick as (params: unknown) => void);

    const observer = new ResizeObserver(() => {
      instance.resize();
    });
    observer.observe(el);

    return () => {
      observer.disconnect();
      instance.off('click', handleClick as (params: unknown) => void);
      instance.dispose();
      chart = undefined;
    };
  });

  $effect(() => {
    if (chart == null) return;

    const tokens = readChartTokens();
    const option = buildPhaseOption({
      phaseProfile,
      worstPhase,
      bestPhase,
      metric,
      tokens,
      activePhases,
    });

    chart.setOption(option, { replaceMerge: ['series'] });
  });
</script>

<div
  bind:this={container}
  data-chart-bg
  data-phase-chart
  class="w-full overflow-hidden rounded-md border border-rule bg-well {onPhaseClick ? 'cursor-pointer' : ''}"
  style:height="{heightPx}px"
></div>
