import {
    HistorySelector,
    historyHours,
    type HistoryRange,
} from '../components/HistoryRange';
import { chartMessage } from '../queryState';
import { useChartRef } from '@/components/useChartRef';
import { createFileRoute } from '@tanstack/react-router';
import { Chart } from 'chart.js/auto';
import type { TooltipItem } from 'chart.js';
import 'chartjs-adapter-date-fns';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Card, CardBody, CardHeader } from '@heroui/card';
import { readingColors } from '@/config/readingColors';
import { $api } from '@/api/client';

export const Route = createFileRoute('/readings')({
    component: Readings,
});

function Readings() {
    const [range, setRange] = useState<HistoryRange>('24h');
    return (
        <div className="space-y-4">
            <HistorySelector range={range} onChange={setRange} />
            <PowerChart
                range={range}
                path="/api/data/siteRealPower"
                title="Site real power"
                label="Net Power"
                color={readingColors.site}
                above="rgba(234, 84, 85, 0.1)"
                below="rgba(0, 208, 132, 0.1)"
            />
            <PowerChart
                range={range}
                path="/api/data/derRealPower"
                title="DER real power"
                label="DER Power"
                color={readingColors.der}
                above="rgba(172, 121, 234, 0.1)"
            />
            <PowerChart
                range={range}
                path="/api/data/loadRealPower"
                title="Load real power"
                label="Load Power"
                color={readingColors.load}
                above="rgba(234, 121, 121, 0.1)"
            />
        </div>
    );
}

interface PowerData {
    _time: string;
    _value: number;
    phase: string;
}

// Common chart options
function chartOptions(range: HistoryRange) {
    const now = Date.now();
    return {
        animation: false,
        scales: {
            x: {
                type: 'time' as const,
                min: now - historyHours[range] * 3_600_000,
                max: now,
                time: {
                    unit:
                        range === '24h' ? ('hour' as const) : ('day' as const),
                },
                grid: {
                    display: false,
                },
                border: {
                    display: false,
                },
                ticks: {
                    padding: 10,
                },
            },
            y: {
                beginAtZero: true,
                grid: {
                    color: 'rgba(255,255,255,0.05)',
                },
                border: {
                    display: false,
                },
                ticks: {
                    padding: 10,
                    callback(tickValue: number | string) {
                        return `${tickValue}W`;
                    },
                },
            },
        },
        maintainAspectRatio: false,
        interaction: {
            intersect: false,
            mode: 'index' as const,
        },
        plugins: {
            legend: {
                display: false,
            },
            tooltip: {
                backgroundColor: 'rgba(0, 0, 0, 0.8)',
                padding: 12,
                titleFont: {
                    size: 13,
                },
                bodyFont: {
                    size: 13,
                },
                displayColors: false,
                callbacks: {
                    label(tooltipItem: TooltipItem<'line'>) {
                        return `${Math.round(tooltipItem.parsed.y ?? 0)}W`;
                    },
                },
            },
        },
    } as const;
}

const chartDataset = (
    label: string,
    color: string,
    data: PowerData[],
    fillAbove: string,
    fillBelow: string,
) => ({
    type: 'line' as const,
    label,
    data: data
        .filter((d) => d.phase === 'net')
        .map((d) => ({
            x: new Date(d._time).getTime(),
            y: d._value,
        })),
    borderColor: color,
    borderWidth: 3,
    tension: 0.4,
    pointStyle: 'circle' as const,
    radius: 0,
    fill: {
        target: 'origin',
        above: fillAbove,
        below: fillBelow,
    },
});

function PowerChart({
    range,
    path,
    title,
    label,
    color,
    above,
    below = above,
}: {
    range: HistoryRange;
    path:
        | '/api/data/siteRealPower'
        | '/api/data/derRealPower'
        | '/api/data/loadRealPower';
    title: string;
    label: string;
    color: string;
    above: string;
    below?: string;
}) {
    const canvasRef = useRef<HTMLCanvasElement | null>(null);
    const chartRef = useChartRef<Chart>();
    const query = $api.useQuery(
        'get',
        path,
        { params: { query: { range } } },
        {
            refetchInterval: range === '24h' ? 10_000 : 300_000,
        },
    );

    const { data } = query;
    const chartData = useMemo(
        () => ({
            datasets: data
                ? [chartDataset(label, color, data, above, below)]
                : [],
        }),
        [data, label, color, above, below],
    );

    useEffect(() => {
        if (!canvasRef.current) return;
        const options = chartOptions(range);
        if (!chartRef.current) {
            chartRef.current = new Chart(canvasRef.current, {
                type: 'line',
                data: chartData,
                options,
            });
        } else {
            chartRef.current.data = chartData;
            chartRef.current.options = options;
            chartRef.current.update();
        }
    }, [chartRef, chartData, range]);

    return (
        <Card>
            <CardHeader>
                <h1>{title}</h1>
            </CardHeader>
            <CardBody>
                <p role="status" className="text-sm text-gray-300">
                    {chartMessage(query)}
                </p>
                <div className="relative h-[500px]">
                    <canvas ref={canvasRef} />
                </div>
            </CardBody>
        </Card>
    );
}
