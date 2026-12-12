import { expect, it, vi } from 'vitest';
import { coordinatorService as service } from './coordinatorService.js';

const { destroy, create } = vi.hoisted(() => {
    const destroy = vi.fn();
    const create = vi.fn(() => ({
        destroy,
        setpoints: {},
        invertersPoller: {},
        siteSamplePoller: {},
        inverterController: {},
    }));
    return { destroy, create };
});
vi.mock('../../coordinator/index.js', () => ({ createCoordinator: create }));

it('auto-starts, rejects duplicate commands and replaces resources on restart', () => {
    const initial = service.getSetpoints();
    expect(service.status().running).toBe(true);
    expect(() => service.start()).toThrow('Coordinator is already running');
    service.stop();
    expect(service.status()).toEqual({ running: false });
    expect(() => service.stop()).toThrow("Coordinator isn't running");
    expect(() => service.getSetpoints()).toThrow('Coordinator is not running');
    expect(destroy).toHaveBeenCalledOnce();
    create.mockImplementationOnce(() => {
        throw new Error('setup failed');
    });
    expect(() => service.start()).toThrow('setup failed');
    expect(service.status()).toEqual({ running: false });
    service.start();
    expect(service.getSetpoints()).not.toBe(initial);
    expect(service.status().running).toBe(true);
});
