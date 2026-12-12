import EventEmitter from 'node:events';
import { defaultPollPushRates, type SEP2Client } from '../client.js';
import type { DERList } from '../models/derList.js';
import { parseDerListXml } from '../models/derList.js';
import { ResourceLink } from './resourceLink.js';
import { PollableResource } from './pollableResource.js';
import { getListAll } from './pagination.js';

export class DerListHelper extends EventEmitter<{
    data: [DERList];
}> {
    private client: SEP2Client;
    private readonly link = new ResourceLink<DerListPollableResource>();

    constructor({ client }: { client: SEP2Client }) {
        super();

        this.client = client;
    }

    public updateHref({ href }: { href: string }) {
        this.link.update(href, () =>
            new DerListPollableResource({
                client: this.client,
                url: href,
                defaultPollRateSeconds: defaultPollPushRates.endDeviceListPoll,
            }).on('data', (data) => {
                this.emit('data', data);
            }),
        );

        return this;
    }

    public destroy() {
        this.link.destroy();
    }
}

class DerListPollableResource extends PollableResource<DERList> {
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
            parseXml: parseDerListXml,
            getItems: (result) => result.ders,
        });
    }
}
