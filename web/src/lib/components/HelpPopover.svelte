<script lang="ts">
  import { CircleHelp, X } from '@lucide/svelte';

  import { clickOutside } from '../clickOutside';

  let open = $state(false);
</script>

<div class="relative" use:clickOutside={{ enabled: open, onClose: () => (open = false) }}>
  <button
    type="button"
    data-help-trigger
    aria-label="Help and shortcuts"
    aria-expanded={open}
    title="Help & shortcuts"
    onclick={() => (open = !open)}
    class="inline-flex size-7 items-center justify-center rounded-md border transition-colors {open
      ? 'border-accent/60 bg-accent-soft text-accent'
      : 'border-rule-strong bg-panel text-muted hover:border-white/25 hover:text-fg'}"
  >
    <CircleHelp size={14} aria-hidden="true" />
  </button>

  {#if open}
    <div
      data-help-popover
      class="absolute top-full right-0 z-40 mt-1.5 w-[32rem] max-w-[calc(100vw-2rem)] rounded-lg border border-rule-strong bg-raised p-3.5 text-xs shadow-xl"
    >
      <div class="mb-2.5 flex items-center justify-between">
        <span class="inline-flex items-center gap-1.5 text-[11px] font-semibold tracking-wide text-fg uppercase">
          <CircleHelp size={13} aria-hidden="true" class="text-accent" />
          Quick Reference
        </span>
        <button
          type="button"
          aria-label="Close help menu"
          onclick={() => (open = false)}
          class="text-hint hover:text-fg"
        >
          <X size={12} aria-hidden="true" />
        </button>
      </div>

      <div class="flex flex-col gap-2.5 text-[11px] leading-relaxed text-muted">
        <section class="rounded border border-rule bg-page/70 p-2">
          <h3 class="m-0 mb-1 text-[11px] font-semibold text-fg">Zoom & Hover</h3>
          <ul class="m-0 flex list-none flex-col gap-0.5 p-0">
            <li><strong class="text-fg">Drag</strong> on any chart to zoom the global window.</li>
            <li>
              <strong class="text-fg">Scroll wheel</strong> zooms around the cursor;
              <strong class="text-fg">double-click</strong> resets zoom.
            </li>
            <li>Hovering syncs dashed crosshairs across all open graphs.</li>
          </ul>
        </section>

        <section class="rounded border border-rule bg-page/70 p-2">
          <h3 class="m-0 mb-1 text-[11px] font-semibold text-fg">Multi-Section Highlights</h3>
          <ul class="m-0 flex list-none flex-col gap-0.5 p-0">
            <li>
              <strong class="text-fg">Highlight mode</strong> drag sets a highlight;
              <strong class="text-fg">Ctrl/Cmd + Drag</strong> adds a new section.
            </li>
            <li>
              <strong class="text-fg">Shift + Click</strong> selects from the last anchor (<strong class="text-fg">
                Ctrl/Cmd + Shift + Click
              </strong> adds).
            </li>
            <li>
              Use <strong class="text-fg">Highlights</strong> in the top bar to pick colors, toggle Global/Local scope, or
              click to zoom.
            </li>
          </ul>
        </section>

        <section class="rounded border border-rule bg-page/70 p-2">
          <h3 class="m-0 mb-1 text-[11px] font-semibold text-fg">Tab Docking &amp; Bottom Stack</h3>
          <ul class="m-0 flex list-none flex-col gap-0.5 p-0">
            <li>
              Drag any tab onto a pane's <strong class="text-fg">left / right / top / bottom</strong> edge to split.
            </li>
            <li>
              Drop a tab onto the <strong class="text-fg">bottom</strong> or
              <strong class="text-fg">left / right</strong> outer edges to stack a new row or column.
            </li>
            <li>Drag row dividers to resize rows independently; double-click to reset.</li>
            <li>
              <strong class="text-fg">Ctrl/Cmd + Z</strong> undoes and
              <strong class="text-fg">Ctrl/Cmd + Shift + Z</strong>
              (or <strong class="text-fg">Ctrl + Y</strong>) redoes layout, zoom, and highlight edits.
            </li>
          </ul>
        </section>

        <section class="rounded border border-rule bg-page/70 p-2">
          <h3 class="m-0 mb-1 text-[11px] font-semibold text-fg">Share & Saved Sessions</h3>
          <ul class="m-0 flex list-none flex-col gap-0.5 p-0">
            <li><strong class="text-fg">Sessions</strong> saves full workspaces locally in your browser.</li>
            <li>
              <strong class="text-fg">Share</strong> copies a compact <code class="font-mono text-fg">#d=</code> link or downloads
              a lossless JSON bundle.
            </li>
          </ul>
        </section>
      </div>
    </div>
  {/if}
</div>
