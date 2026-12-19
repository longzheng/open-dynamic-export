import EventEmitter from 'node:events';
import type { SEP2Client } from '../client.js';
import { defaultPollPushRates } from '../client.js';
import {
    parseEndDeviceListXml,
    type EndDeviceList,
} from '../models/endDeviceList.js';
import { ResourceLink } from './resourceLink.js';
import { PollableResource } from './pollableResource.js';
import { getListAll } from './pagination.js';

export class EndDeviceListHelper extends EventEmitter<{
    data: [EndDeviceList];
}> {
    private client: SEP2Client;
    private readonly link = new ResourceLink<EndDeviceListPollableResource>();

    constructor({ client }: { client: SEP2Client }) {
        super();

        this.client = client;
    }

    updateHref({ href }: { href: string }) {
        this.link.update(href, () =>
            new EndDeviceListPollableResource({
                client: this.client,
                url: href,
                defaultPollRateSeconds: defaultPollPushRates.endDeviceListPoll,
            }).on('data', (data) => {
                this.emit('data', data);
            }),
        );

        return this;
    }

    public async refresh() {
        await this.link.resource?.poll();
    }

    public destroy() {
        this.link.destroy();
    }
}

class EndDeviceListPollableResource extends PollableResource<EndDeviceList> {
    async get({
        client,
        url,
        signal,
    }: {
        client: SEP2Client;
        url: string;
        signal: AbortSignal;
    }) {
        return getListAll({
            client,
            url,
            options: { signal },
            parseXml: parseEndDeviceListXml,
            getItems: (result) => result.endDevices,
        });
    }
}
