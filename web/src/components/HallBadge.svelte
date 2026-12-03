<script lang="ts">
  import Badge from "./ui/Badge.svelte";
  import HallLogo from "./HallLogo.svelte";
  import { HALL_LOGOS } from "$lib/brands";
  import { filmFormatNote, hallStyle, isFilmFormat } from "$lib/utils";
  import { Film } from "@lucide/svelte";

  interface Props {
    hall: string;
  }

  let { hall }: Props = $props();
  const style = $derived(hallStyle(hall));
  const logo = $derived(HALL_LOGOS[hall]);
</script>

{#if logo}
  <HallLogo {hall} label={style.label} height={hall === "IMAX" ? 12 : 15} />
{:else if isFilmFormat(hall)}
  <Badge class={style.class} title={filmFormatNote(hall)}>
    <Film size={11} aria-hidden="true" />
    {style.label}
  </Badge>
{:else}
  <Badge class={style.class}>{style.label}</Badge>
{/if}
