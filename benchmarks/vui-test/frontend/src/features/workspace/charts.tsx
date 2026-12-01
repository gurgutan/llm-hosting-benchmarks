import { formatTimestamp } from "../../shared/timezone";
import { useTimezone } from "../../shared/timezoneContext";
import { useCallback, useEffect, useState, type CSSProperties } from "react";
import { chartData, chartScale, COLORS, numberLabel, PLOT, segments, type Point } from "./chartData";
import type { AggregateRendererProps } from "./renderers";

export function BarChart(props: AggregateRendererProps) { return <Chart {...props} kind="bar" />; }
export function LineChart(props: AggregateRendererProps) { return <Chart {...props} kind="line" />; }
export function AreaChart(props: AggregateRendererProps) { return <Chart {...props} kind="area" />; }

interface ActivePoint { readonly point: Point; readonly series: string; readonly x: number }
function Chart({ title, result, aggregation, unit, kind }: AggregateRendererProps & { readonly kind: "bar" | "line" | "area" }) {
  const timezone = useTimezone();
  const { surfaceRef, pointScale } = usePointScale(kind === "line");
  const [active, setActive] = useState<ActivePoint | null>(null);
  useEffect(() => setActive(null), [result.rows, aggregation]);
  const data = chartData(result.rows, aggregation);
  const displayLabel = (label: string) => data.temporal ? formatTimestamp(label, timezone) : label;
  const values = data.series.flatMap((series) => series.points.flatMap((point) => point.value === null ? [] : [point.value]));
  if (!values.length) return <p className="workspace-empty" role="status">{result.message ?? (result.status === "loading" ? "Загрузка…" : "Нет данных")}</p>;
  const scale = chartScale(values);
  const spacing = data.labels.length > 1 ? Math.min(...data.labels.slice(1).map((label, index) => label.x - data.labels[index].x)) : 1;
  const groupWidth = kind === "bar" ? PLOT.width * (data.temporal ? spacing / (1 + spacing) : 1 / data.labels.length) : 0;
  const xFor = (x: number) => PLOT.left + groupWidth / 2 + x * (PLOT.width - groupWidth);
  const tooltipValue = active?.point.value === null || !active ? "" : `${numberLabel(active.point.value)}${unit ? ` ${unit}` : ""}`;
  return <div className="workspace-chart-frame">
    <div className="chart-plot"><svg ref={surfaceRef} className={`workspace-chart workspace-chart-${kind}`} role="img" aria-label={title === "Количество сообщений" ? "Гистограмма событий" : title} viewBox="0 0 600 180" preserveAspectRatio="none">
      <g className="chart-grid" aria-hidden="true">{scale.ticks.map((tick) => <path key={tick} d={`M${PLOT.left} ${scale.y(tick)}H${PLOT.right}`} />)}<path className="chart-axis-line" d={`M${PLOT.left} ${scale.y(0)}H${PLOT.right}`} /></g>
      {data.series.map((series, seriesIndex) => <g key={series.key} style={{ "--series-color": COLORS[seriesIndex % COLORS.length] } as CSSProperties} className="chart-series">
        {kind !== "bar" && segments(series.points, aggregation?.groupings.find((group) => group.kind === "time")?.interval).map((part, index) => <g key={index}>{kind === "area" && <polygon className="area" points={`${xFor(part[0].x)},${scale.y(0)} ${part.map((point) => `${xFor(point.x)},${scale.y(point.value!)}`).join(" ")} ${xFor(part[part.length - 1].x)},${scale.y(0)}`} />}<polyline points={part.map((point) => `${xFor(point.x)},${scale.y(point.value!)}`).join(" ")} /></g>)}
        {series.points.map((point, index) => point.value === null ? null : <ChartMark pointScale={kind === "line" ? pointScale : undefined} key={index} {...{ point, kind }} x={kind === "bar" ? xFor(point.x) - groupWidth / 2 + (seriesIndex + 0.5) * groupWidth / data.series.length : xFor(point.x)} y={scale.y(point.value)} baseline={scale.y(0)} width={groupWidth / data.series.length} label={`${data.temporal ? "Время" : "Категория"} ${displayLabel(point.label)}; ${series.label}; значение ${numberLabel(point.value)}${unit ? ` ${unit}` : ""}`} onActivate={(x) => setActive({ point, series: series.label, x })} onDeactivate={() => setActive(null)} />)}
      </g>)}
    </svg>
    {active && <div className="chart-bar-tooltip" role="tooltip" aria-label={`${data.temporal ? "Время" : "Категория"} ${displayLabel(active.point.label)}; значение ${tooltipValue}`} style={{ left: `clamp(76px, ${active.x / 600 * 100}%, calc(100% - 76px))` }}><span>{displayLabel(active.point.label)}</span><span>{active.series}</span><span>Значение: {tooltipValue}</span></div>}
    <div className="chart-y-axis" aria-label={`Вертикальная шкала ${title}`}>{scale.ticks.map((tick) => <span key={tick} style={{ top: `${(scale.y(tick) - PLOT.top) / PLOT.height * 100}%` }}>{numberLabel(tick)}</span>)}</div>
    </div><div className="chart-time-axis" aria-label={`${data.temporal ? "Временная шкала" : "Категории"} ${title}`}>{data.labels.filter((_, index) => [0, Math.floor((data.labels.length - 1) / 2), data.labels.length - 1].includes(index)).map(({ label, x }) => <time key={`${label}-${x}`} style={{ left: `${xFor(x) / 600 * 100}%` }} dateTime={data.temporal ? label : undefined} title={displayLabel(label)}>{data.temporal ? formatTimestamp(label, timezone, true) : label}</time>)}</div>
    <ul className="chart-legend" aria-label={`Серии ${title}`}>{data.series.map((series, index) => <li key={series.key}><span style={{ background: COLORS[index % COLORS.length] }} />{series.label}</li>)}</ul>
  </div>;
}

function ChartMark({ pointScale, kind, x, y, baseline, width, label, onActivate, onDeactivate }: { readonly pointScale?: { readonly x: number; readonly y: number }; readonly point: Point; readonly kind: string; readonly x: number; readonly y: number; readonly baseline: number; readonly width: number; readonly label: string; readonly onActivate: (x: number) => void; readonly onDeactivate: () => void }) {
  const events = { tabIndex: 0, role: "graphics-symbol", "aria-label": label, onFocus: () => onActivate(x), onBlur: onDeactivate };
  return <g className="chart-bar" onPointerEnter={() => onActivate(x)} onPointerLeave={onDeactivate}>
    {kind === "bar" ? <><rect className="chart-hover-column" x={x - width / 2} y={PLOT.top} width={width} height={PLOT.height} /><rect {...events} className="chart-bar-column" x={x - width * 0.4} y={Math.min(y, baseline)} width={width * 0.8} height={Math.max(1, Math.abs(baseline - y))}><title>{label}</title></rect></> : <circle transform={pointScale ? `translate(${x} ${y}) scale(${pointScale.x} ${pointScale.y}) translate(${-x} ${-y})` : undefined} {...events} className="chart-point" cx={x} cy={y} r={4}><title>{label}</title></circle>}
  </g>;
}

function usePointScale(enabled: boolean) {
  const [surface, setSurface] = useState<SVGSVGElement | null>(null);
  const [pointScale, setPointScale] = useState({ x: 1, y: 1 });
  const surfaceRef = useCallback((node: SVGSVGElement | null) => setSurface(node), []);
  useEffect(() => {
    if (!enabled || !surface || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(([entry]) => {
      const { width, height } = entry.contentRect;
      if (width > 0 && height > 0) setPointScale({ x: 600 / width, y: 180 / height });
    });
    observer.observe(surface);
    return () => observer.disconnect();
  }, [enabled, surface]);
  return { surfaceRef, pointScale };
}
