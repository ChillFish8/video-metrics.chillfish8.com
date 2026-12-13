<script lang="ts" module>
  import type { Tone } from '../ui/types';

  export interface FfvshipExample {
    id: 'cvvdp' | 'butteraugli' | 'ssimu2';
    label: string;
    tone: Tone;
    columnsNote: string;
    command: string;
  }

  export const FFVSHIP_EXAMPLES: readonly FfvshipExample[] = [
    {
      id: 'cvvdp',
      label: 'CVVDP',
      tone: 'info',
      columnsNote: '1 column · cumulative running JOD (0 to 10, higher is better)',
      command:
        'FFVship --source source.mkv --encoded encoded.mkv -m CVVDP --displayModel standard_fhd --json cvvdp.json',
    },
    {
      id: 'butteraugli',
      label: 'Butteraugli',
      tone: 'warn',
      columnsNote: '3 columns · Q-norm, 3-norm, inf-norm (lower is better)',
      command:
        'FFVship --source source.mkv --encoded encoded.mkv -m Butteraugli --intensity-target 203 --qnorm 5 --json butteraugli.json',
    },
    {
      id: 'ssimu2',
      label: 'SSIMULACRA2',
      tone: 'ok',
      columnsNote: '1 column · per-frame score (higher is better)',
      command: 'FFVship --source source.mkv --encoded encoded.mkv -m SSIMULACRA2 --json ssimu2.json',
    },
  ];
</script>

<script lang="ts">
  import { Check, Copy } from '@lucide/svelte';

  import { toast } from '../toast.svelte';
  import Badge from '../ui/Badge.svelte';
  import Button from '../ui/Button.svelte';
  import Panel from '../ui/Panel.svelte';

  let copiedId: FfvshipExample['id'] | null = $state(null);
  let resetTimer: ReturnType<typeof setTimeout> | undefined;

  async function copyCommand(example: FfvshipExample): Promise<void> {
    if (!navigator.clipboard?.writeText) {
      toast.error('Clipboard access is unavailable in this browser.');
      return;
    }

    try {
      await navigator.clipboard.writeText(example.command);
      copiedId = example.id;
      toast.ok(`Copied ${example.label} command.`);

      if (resetTimer !== undefined) {
        clearTimeout(resetTimer);
      }

      resetTimer = setTimeout(() => {
        copiedId = null;
      }, 2000);
    } catch {
      toast.error(`Could not copy ${example.label} command to clipboard.`);
    }
  }
</script>

<Panel title="Generating metrics with FFVship" meta="FFVship CLI">
  <div class="flex flex-col gap-3">
    {#each FFVSHIP_EXAMPLES as example (example.id)}
      {@const isCopied = copiedId === example.id}
      <div data-example={example.id} class="flex flex-col gap-2 rounded-md border border-rule bg-page/60 p-3.5">
        <div class="flex flex-wrap items-center gap-2">
          <Badge tone={example.tone} mono>{example.label}</Badge>
          <span class="text-xs text-muted">{example.columnsNote}</span>

          <div class="ml-auto">
            <Button
              variant="ghost"
              size="sm"
              icon={isCopied ? Check : Copy}
              aria-label={`Copy ${example.label} command`}
              onclick={() => copyCommand(example)}
            >
              {isCopied ? 'Copied' : 'Copy'}
            </Button>
          </div>
        </div>

        <pre class="m-0 overflow-x-auto rounded border border-rule bg-well px-3 py-2.5 font-mono text-xs text-fg"><code
            >{example.command}</code
          ></pre>
      </div>
    {/each}
  </div>
</Panel>
