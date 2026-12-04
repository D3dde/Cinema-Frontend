<script lang="ts">
  import type { SeatAvailability } from "$lib/types";
  import { formatUpdatedAt } from "$lib/format";
  import { cn } from "$lib/utils";

  interface Props {
    availability: SeatAvailability;
  }

  let { availability }: Props = $props();

  const soldOut = $derived(availability.available <= 0);
  const label = $derived(
    soldOut
      ? "Esaurito"
      : availability.percentFree === 0
        ? "<1% liberi"
        : `${availability.percentFree}% liberi`,
  );
  const tone = $derived(
    soldOut || availability.percentFree < 15
      ? "red"
      : availability.percentFree < 50
        ? "amber"
        : "emerald",
  );
  const classes = {
    emerald:
      "bg-emerald-500/10 text-emerald-700 ring-emerald-500/25 dark:bg-emerald-400/10 dark:text-emerald-300 dark:ring-emerald-400/25",
    amber:
      "bg-amber-500/10 text-amber-700 ring-amber-500/25 dark:bg-amber-400/10 dark:text-amber-300 dark:ring-amber-400/25",
    red:
      "bg-red-500/10 text-red-700 ring-red-500/25 dark:bg-red-400/10 dark:text-red-300 dark:ring-red-400/25",
  };
  const title = $derived(
    soldOut
      ? `Nessun posto libero su ${availability.total} · aggiornato ${formatUpdatedAt(availability.updatedAt)}`
      : `${availability.available} posti liberi su ${availability.total} · aggiornato ${formatUpdatedAt(availability.updatedAt)}`,
  );
</script>

<span
  class={cn(
    "inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px] font-medium tabular-nums ring-1 ring-inset",
    classes[tone],
  )}
  title={title}
  aria-label={title}
>
  <span class="h-1.5 w-1.5 shrink-0 rounded-full bg-current" aria-hidden="true"></span>
  {label}
</span>
