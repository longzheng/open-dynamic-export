import EventEmitter from 'events';
import { defaultPollPushRates, type SEP2Client } from '../client.js';
import {
    parseRegistrationXml,
    type Registration,
} from '../models/registration.js';
import { ResourceLink } from './resourceLink.js';
import { PollableResource } from './pollableResource.js';

export class RegistrationHelper extends EventEmitter<{
    data: [Registration, href: string];
}> {
    private client: SEP2Client;
    private readonly link = new ResourceLink<RegistrationPollableResource>();

    constructor({ client }: { client: SEP2Client }) {
        super();

        this.client = client;
    }

    public updateHref({ href }: { href: string }) {
        this.link.update(href, () =>
            new RegistrationPollableResource({
                client: this.client,
                url: href,
                defaultPollRateSeconds: defaultPollPushRates.endDeviceListPoll,
            }).on('data', (data) => {
                this.emit('data', data, href);
            }),
        );

        return this;
    }

    public destroy() {
        this.link.destroy();
    }
}

class RegistrationPollableResource extends PollableResource<Registration> {
    async get({
        client,
        url,
        signal,
    }: {
        client: SEP2Client;
        url: string;
        signal: AbortSignal;
    }) {
        const xml = await client.get(url, { signal });

        return parseRegistrationXml(xml);
    }
}
