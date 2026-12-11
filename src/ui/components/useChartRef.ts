import { useEffect, useRef } from 'react';

// A mounted chart is reused across query updates. Release its canvas and
// event listeners on route changes and React Strict Mode remounts.
export function useChartRef<T extends { destroy(): void }>() {
    const ref = useRef<T | null>(null);
    useEffect(
        () => () => {
            ref.current?.destroy();
            ref.current = null;
        },
        [],
    );
    return ref;
}
