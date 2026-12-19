import type { components } from '@/api/schema';

export type HistoryRange = components['schemas']['HistoryRange'];

export const historyHours = { '24h': 24, '7d': 168, '30d': 720 };

export function HistorySelector({
    range,
    onChange,
}: {
    range: HistoryRange;
    onChange: (range: HistoryRange) => void;
}) {
    return (
        <div
            role="group"
            aria-label="History range"
            className="flex items-center justify-end gap-1"
        >
            <span className="mr-2 text-sm text-gray-300">History</span>
            {(['24h', '7d', '30d'] as const).map((value) => (
                <button
                    key={value}
                    type="button"
                    aria-pressed={value === range}
                    onClick={() => onChange(value)}
                    className="rounded-lg bg-default-100 px-4 py-2 text-sm font-medium hover:bg-default-200 aria-pressed:bg-primary aria-pressed:text-white"
                >
                    {value}
                </button>
            ))}
        </div>
    );
}
