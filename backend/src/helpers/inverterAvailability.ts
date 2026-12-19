export type InverterAvailability =
    | 'waiting'
    | 'complete'
    | 'partial'
    | 'offline';

// A DER sample is produced only after every inverter has reported at least
// once. A zero-watt reading alone cannot distinguish a failed poll from night.
export function inverterAvailability(
    results: readonly { success: boolean }[] | null,
    sampleReady: boolean,
): InverterAvailability {
    if (!sampleReady || !results?.length) return 'waiting';
    if (results.every((result) => result.success)) return 'complete';
    if (results.some((result) => result.success)) return 'partial';
    return 'offline';
}
