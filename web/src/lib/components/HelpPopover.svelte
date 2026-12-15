<script lang="ts">
  import { CircleHelp, Highlighter, LayoutPanelTop, Share2, X, ZoomIn } from '@lucide/svelte';

  import { clickOutside } from '../clickOutside';

  const KBD_CLASS = 'rounded border border-rule-strong bg-well px-1.5 py-0.5 font-mono text-[11px] text-fg';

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
          <h3 class="m-0 mb-1 flex items-center gap-1.5 text-[11px] font-semibold text-fg">
            <ZoomIn size={12} aria-hidden="true" class="text-accent" />
            <span>Zoom &amp; Hover</span>
          </h3>
          <ul class="m-0 flex list-none flex-col gap-1 p-0">
            <li><strong class="text-fg">Drag</strong> on any chart to zoom the global window.</li>
            <li>
              <strong class="text-fg">Scroll wheel</strong> on a chart or the top timeline zooms around the cursor.
              <strong class="text-fg">Double-click</strong> resets zoom.
            </li>
            <li>
              <kbd class={KBD_CLASS}>Shift</kbd> / <kbd class={KBD_CLASS}>Space</kbd> +
              <strong class="text-fg">Drag</strong> pans across a zoomed clip.
            </li>
            <li>Hovering syncs dashed crosshairs across all open graphs.</li>
          </ul>
        </section>

        <section class="rounded border border-rule bg-page/70 p-2">
          <h3 class="m-0 mb-1 flex items-center gap-1.5 text-[11px] font-semibold text-fg">
            <Highlighter size={12} aria-hidden="true" class="text-warn" />
            <span>Multi-Section Highlights</span>
          </h3>
          <ul class="m-0 flex list-none flex-col gap-1 p-0">
            <li>
              <strong class="text-fg">Highlight mode</strong> drag sets a highlight.
              <kbd class={KBD_CLASS}>Ctrl</kbd>/<kbd class={KBD_CLASS}>Cmd</kbd> +
              <strong class="text-fg">Drag</strong> adds a new section.
            </li>
            <li>
              <kbd class={KBD_CLASS}>Shift</kbd> + <strong class="text-fg">Click</strong> selects from the last anchor (<kbd
                class={KBD_CLASS}
              >
                Ctrl
              </kbd>/<kbd class={KBD_CLASS}>Cmd</kbd> +
              <kbd class={KBD_CLASS}>Shift</kbd> + <strong class="text-fg">Click</strong> adds).
            </li>
            <li>
              In <strong class="text-fg">Select</strong> mode, press <kbd class={KBD_CLASS}>Delete</kbd> or
              <kbd class={KBD_CLASS}>Backspace</kbd> to remove a selected highlight, or <kbd class={KBD_CLASS}>Esc</kbd>
              to cancel a drag.
            </li>
            <li>
              Use <strong class="text-fg">Highlights</strong> in the top bar to pick colors, toggle Global/Local scope, or
              click to zoom.
            </li>
          </ul>
        </section>

        <section class="rounded border border-rule bg-page/70 p-2">
          <h3 class="m-0 mb-1 flex items-center gap-1.5 text-[11px] font-semibold text-fg">
            <LayoutPanelTop size={12} aria-hidden="true" class="text-accent" />
            <span>Tab Docking &amp; Bottom Stack</span>
          </h3>
          <ul class="m-0 flex list-none flex-col gap-1 p-0">
            <li>
              Drag any tab onto a pane's <strong class="text-fg">left / right / top / bottom</strong> edge to split.
            </li>
            <li>
              Drop a tab onto the <strong class="text-fg">bottom</strong> or
              <strong class="text-fg">left / right</strong> outer edges to stack a new row or column.
            </li>
            <li>Drag row dividers to resize rows independently. Double-click to reset.</li>
            <li>
              <kbd class={KBD_CLASS}>Ctrl</kbd>/<kbd class={KBD_CLASS}>Cmd</kbd> + <kbd class={KBD_CLASS}>Z</kbd>
              undoes and <kbd class={KBD_CLASS}>Ctrl</kbd>/<kbd class={KBD_CLASS}>Cmd</kbd> +
              <kbd class={KBD_CLASS}>Shift</kbd> + <kbd class={KBD_CLASS}>Z</kbd> (or
              <kbd class={KBD_CLASS}>Ctrl</kbd> + <kbd class={KBD_CLASS}>Y</kbd>) redoes layout, zoom, and highlight
              edits.
            </li>
            <li>
              Click <strong class="text-fg">Formula</strong> in the header or <strong class="text-fg">+</strong> in a
              pane to plot custom expressions using <code class="font-mono text-fg">d1</code>,
              <code class="font-mono text-fg">norm3</code>, <code class="font-mono text-fg">qnorm</code>,
              <code class="font-mono text-fg">max</code>, <code class="font-mono text-fg">frame</code>, or
              <code class="font-mono text-fg">t</code>.
            </li>
          </ul>
        </section>

        <section class="rounded border border-rule bg-page/70 p-2">
          <h3 class="m-0 mb-1 flex items-center gap-1.5 text-[11px] font-semibold text-fg">
            <Share2 size={12} aria-hidden="true" class="text-accent" />
            <span>Share &amp; Saved Sessions</span>
          </h3>
          <ul class="m-0 flex list-none flex-col gap-1 p-0">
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
