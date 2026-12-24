interface WaterLoadingOverlayProps {
  /** Progress from 0 to 100. When omitted/null, animates smoothly as an indeterminate wave. */
  progressPct?: number | null;
}

/**
 * Red liquid/water wave loading animation layer rendered inside an active processing button.
 * Parent button must have `relative overflow-hidden`.
 */
export function WaterLoadingOverlay({ progressPct }: WaterLoadingOverlayProps) {
  const clamped =
    typeof progressPct === 'number' && Number.isFinite(progressPct)
      ? Math.max(18, Math.min(100, Math.round(progressPct)))
      : null;

  return (
    <span aria-hidden="true" className="btn-water-layer">
      <span
        className={`btn-water-fill ${clamped === null ? 'btn-water-indeterminate' : ''}`}
        style={clamped !== null ? { height: `${clamped}%` } : undefined}
      >
        <span className="btn-water-wave btn-water-wave-back" />
        <span className="btn-water-wave btn-water-wave-front" />
        <span className="btn-water-bubble btn-water-bubble-1" />
        <span className="btn-water-bubble btn-water-bubble-2" />
        <span className="btn-water-bubble btn-water-bubble-3" />
      </span>
    </span>
  );
}
