<!-- SPDX-License-Identifier: MIT -->
<script lang="ts">
  /**
   * Stands in for `SliderInput` in the audio-section test: a range input whose
   * input events are a drag's live changes and whose change event is its release.
   */
  let {
    value,
    min,
    max,
    step,
    onChange,
    onLiveChange,
  }: {
    value: number | 'mixed'
    min: number
    max: number
    step?: number
    onChange: (value: number) => void
    onLiveChange?: (value: number) => void
  } = $props()
</script>

<input
  type="range"
  {min}
  {max}
  {step}
  value={value === 'mixed' ? min : value}
  oninput={(event) => onLiveChange?.(Number(event.currentTarget.value))}
  onchange={(event) => onChange(Number(event.currentTarget.value))}
/>
