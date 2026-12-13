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
  }

  let { phaseProfile, worstPhase, bestPhase, metric, heightPx = 140 }: Props = $props();

  let container: HTMLDivElement | undefined = $state();
  let chart: EChartsType | undefined = $state();

  $effect(() => {
    const el = container;
    if (el == null) return;

    const theme = registerChartTheme();
    const instance = echarts.init(el, theme, { renderer: 'canvas' });
    chart = instance;

    const observer = new ResizeObserver(() => {
      instance.resize();
    });
    observer.observe(el);

    return () => {
      observer.disconnect();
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
    });

    chart.setOption(option, { replaceMerge: ['series'] });
  });
</script>

<div
  bind:this={container}
  data-chart-bg
  class="w-full overflow-hidden rounded-md border border-rule bg-well"
  style:height="{heightPx}px"
></div>
