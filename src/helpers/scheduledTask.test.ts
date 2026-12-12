import { afterEach, expect, it, vi } from 'vitest';
import { ScheduledTask } from './scheduledTask.js';

afterEach(() => {
    vi.useRealTimers();
});

it('owns one tick and invalidates superseded runs', () => {
    vi.useFakeTimers();
    const task = new ScheduledTask();
    const tick = vi.fn();
    expect(task.phase).toBe('idle');
    const first = task.begin()!;
    expect(task.phase).toBe('running');
    expect(first()).toBe(true);
    task.schedule(tick, 10);
    expect(first()).toBe(false);
    expect(task.phase).toBe('waiting');
    task.schedule(tick, 20);
    vi.advanceTimersByTime(10);
    expect(tick).not.toHaveBeenCalled();
    vi.advanceTimersByTime(10);
    expect(tick).toHaveBeenCalledOnce();
    expect(task.phase).toBe('idle');
    const second = task.begin()!;
    const third = task.begin()!;
    expect(second()).toBe(false);
    task.stop();
    expect(third()).toBe(false);
});

it('cannot restart during cancellation or from a late completion', () => {
    vi.useFakeTimers();
    const task = new ScheduledTask();
    const tick = vi.fn();
    task.schedule(tick, 10);
    task.controller.signal.addEventListener('abort', () =>
        task.schedule(tick, 1),
    );
    task.stop();
    task.stop();
    expect(task.controller.signal.aborted).toBe(true);
    expect(task.begin()).toBeUndefined();
    task.schedule(tick, 10);
    vi.runAllTimers();
    expect(task.phase).toBe('stopped');
    expect(tick).not.toHaveBeenCalled();
});
