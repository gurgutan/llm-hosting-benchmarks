import { useEffect, useId, useState } from "react";

export function NamedNumber({ title, value, name }: {
  readonly title: string;
  readonly value: string;
  readonly name: string;
}) {
  const tooltipId = useId();
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const [dismissed, setDismissed] = useState(false);
  const visible = (hovered || focused) && !dismissed;
  useTooltipDismiss(visible, () => setDismissed(true));
  return <div className="workspace-number-metric"
    onMouseEnter={() => { setHovered(true); setDismissed(false); }} onMouseLeave={() => setHovered(false)}>
    <output className="workspace-single-number" aria-label={title} aria-describedby={tooltipId} tabIndex={0}
      onFocus={() => { setFocused(true); setDismissed(false); }} onBlur={() => setFocused(false)}>
      {value}
    </output>
    <span className="workspace-number-caption" aria-hidden="true">{name}</span>
    <span id={tooltipId} className="workspace-number-tooltip" role="tooltip" hidden={!visible}>{name}</span>
  </div>;
}

function useTooltipDismiss(visible: boolean, onDismiss: () => void) {
  useEffect(() => {
    if (!visible) return;
    const dismiss = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.stopPropagation();
      onDismiss();
    };
    document.addEventListener("keydown", dismiss, true);
    return () => document.removeEventListener("keydown", dismiss, true);
  }, [visible, onDismiss]);
}
