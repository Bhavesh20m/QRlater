import React, { useState } from 'react';
import type { DailyChartPoint } from '../types/platform.ts';

interface ScanActivityChartProps {
  data: DailyChartPoint[];
  height?: number;
}

export function ScanActivityChart({ data, height = 220 }: ScanActivityChartProps) {
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);

  if (!data || data.length === 0) {
    return (
      <div className="h-48 flex items-center justify-center text-sm text-slate-500">
        No scan activity recorded yet.
      </div>
    );
  }

  const maxCount = Math.max(4, ...data.map((d) => d.count));
  const width = 720;
  const padLeft = 36;
  const padRight = 12;
  const padTop = 16;
  const padBottom = 28;
  const plotW = width - padLeft - padRight;
  const plotH = height - padTop - padBottom;
  const barSlotW = plotW / data.length;
  const barW = Math.max(4, Math.min(18, barSlotW * 0.65));

  const yTicks = [0, Math.ceil(maxCount / 2), maxCount];

  return (
    <div className="relative w-full">
      <svg
        viewBox={`0 0 ${width} ${height}`}
        className="w-full h-auto overflow-visible"
        role="img"
        aria-label="Daily QR scan activity chart"
      >
        {yTicks.map((tick, i) => {
          const y = padTop + plotH - (tick / maxCount) * plotH;
          return (
            <g key={i}>
              <line
                x1={padLeft}
                x2={width - padRight}
                y1={y}
                y2={y}
                stroke="#e2e8f0"
                strokeDasharray={tick === 0 ? undefined : '3 3'}
              />
              <text
                x={padLeft - 8}
                y={y + 4}
                textAnchor="end"
                fontSize="10"
                fill="#64748b"
                className="font-mono tabular-nums"
              >
                {tick}
              </text>
            </g>
          );
        })}

        {data.map((point, idx) => {
          const x = padLeft + idx * barSlotW + (barSlotW - barW) / 2;
          const barH = point.count > 0 ? Math.max(3, (point.count / maxCount) * plotH) : 0;
          const y = padTop + plotH - barH;
          const isHovered = hoveredIdx === idx;
          const showLabel = idx === 0 || idx === Math.floor(data.length / 2) || idx === data.length - 1;

          return (
            <g
              key={point.date}
              onMouseEnter={() => setHoveredIdx(idx)}
              onMouseLeave={() => setHoveredIdx(null)}
            >
              <rect
                x={padLeft + idx * barSlotW}
                y={padTop}
                width={barSlotW}
                height={plotH}
                fill="transparent"
              />
              {barH > 0 ? (
                <rect
                  x={x}
                  y={y}
                  width={barW}
                  height={barH}
                  rx={2}
                  fill={isHovered ? '#312e81' : '#4338ca'}
                />
              ) : (
                <rect
                  x={x}
                  y={padTop + plotH - 2}
                  width={barW}
                  height={2}
                  rx={1}
                  fill="#e2e8f0"
                />
              )}
              {showLabel && (
                <text
                  x={padLeft + idx * barSlotW + barSlotW / 2}
                  y={height - 6}
                  textAnchor="middle"
                  fontSize="10"
                  fill="#64748b"
                >
                  {point.label}
                </text>
              )}
            </g>
          );
        })}
      </svg>

      {hoveredIdx !== null && data[hoveredIdx] && (
        <div className="mt-2 flex items-center justify-between text-xs text-slate-600 px-1">
          <span>{data[hoveredIdx].label} ({data[hoveredIdx].date})</span>
          <span className="font-mono font-semibold text-indigo-700 tabular-nums">
            {data[hoveredIdx].count} {data[hoveredIdx].count === 1 ? 'scan' : 'scans'}
          </span>
        </div>
      )}
    </div>
  );
}
