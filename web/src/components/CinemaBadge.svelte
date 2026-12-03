<script lang="ts">
  import { app } from "$lib/state.svelte";
  import { cn } from "$lib/utils";
  import CinemaLogo from "./CinemaLogo.svelte";

  interface Props {
    cinemaId: string;
    class?: string;
    height?: number;
    /** Show the short cinema name next to the logo (useful with two Arcadia venues). */
    showName?: boolean;
  }

  let { cinemaId, class: className, height = 16, showName = true }: Props = $props();
  const cinema = $derived(app.cinemas.find((c) => c.id === cinemaId));
</script>

<span class={cn("inline-flex min-w-0 items-center gap-1.5", className)}>
  <CinemaLogo {cinemaId} {height} />
  {#if showName && cinema}
    <span class="truncate text-xs font-medium">{cinema.shortName}</span>
  {/if}
</span>
