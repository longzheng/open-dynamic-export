import { EventEmitter } from 'node:events';
import { expect, it, vi } from 'vitest';
import * as v from 'valibot';
import { pinoLogger } from '../helpers/logger.js';
import { MqttSubscription } from './mqttSubscription.js';

const { connect } = vi.hoisted(() => ({ connect: vi.fn() }));
vi.mock('mqtt', () => ({ default: { connect } }));

it('holds the last valid payload across errors and reconnects until stopped', () => {
    const client = Object.assign(new EventEmitter(), {
        subscribe: vi.fn(),
        end: vi.fn(),
    });
    connect.mockReturnValue(client);
    const subscription = new MqttSubscription(
        { host: 'mqtt://localhost', topic: 'limits' },
        v.object({ limit: v.number() }),
        pinoLogger,
    );
    expect(subscription.latest).toBeUndefined();
    client.emit('connect');
    client.emit('message', 'limits', Buffer.from('{"limit":0}'));
    client.emit('message', 'limits', Buffer.from('{'));
    client.emit('message', 'limits', Buffer.from('{}'));
    client.emit('connect');
    expect(subscription.latest).toEqual({ limit: 0 });
    subscription.destroy();
    subscription.destroy();
    client.emit('message', 'limits', Buffer.from('{"limit":10}'));
    client.emit('connect');
    expect(subscription.latest).toBeUndefined();
    expect(client.subscribe).toHaveBeenCalledTimes(2);
    expect(client.end).toHaveBeenCalledOnce();
});
