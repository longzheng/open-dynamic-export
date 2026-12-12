import EventEmitter from 'node:events';
import * as v from 'valibot';
import type { SEP2Client } from '../client.js';
import { defaultPollPushRates } from '../client.js';
import {
    parseDerProgramListXml,
    type DERProgramList,
} from '../models/derProgramList.js';
import { derProgramSchema } from '../models/derProgram.js';
import {
    defaultDERControlSchema,
    parseDefaultDERControlXml,
} from '../models/defaultDerControl.js';
import { parseDerControlListXml } from '../models/derControlList.js';
import { derControlSchema } from '../models/derControl.js';
import { getListAll } from './pagination.js';
import { ResourceLink } from './resourceLink.js';
import { PollableResource } from './pollableResource.js';

export const derProgramListDataSchema = v.array(
    v.object({
        program: derProgramSchema,
        defaultDerControl: v.optional(defaultDERControlSchema),
        derControls: v.optional(v.array(derControlSchema)),
    }),
);

export type DerProgramListData = v.InferOutput<typeof derProgramListDataSchema>;

export class DerProgramListHelper extends EventEmitter<{
    data: [DerProgramListData];
    pollError: [];
}> {
    private client: SEP2Client;
    private readonly link = new ResourceLink<DerProgramListPollableResource>();

    constructor({ client }: { client: SEP2Client }) {
        super();

        this.client = client;
    }

    updateHref({ href }: { href: string }) {
        this.link.update(href, () =>
            new DerProgramListPollableResource({
                client: this.client,
                url: href,
                defaultPollRateSeconds: defaultPollPushRates.derProgramListPoll,
            })
                .on('data', ({ programs }) => this.emit('data', programs))
                .on('pollError', () => this.emit('pollError')),
        );

        return this;
    }

    public destroy() {
        this.link.destroy();
    }
}

class DerProgramListPollableResource extends PollableResource<{
    pollRate: DERProgramList['pollRate'];
    programs: DerProgramListData;
}> {
    async get({
        client,
        url,
        signal,
    }: {
        client: SEP2Client;
        url: string;
        signal: AbortSignal;
    }) {
        const data = await getListAll({
            client,
            url,
            options: { signal },
            parseXml: parseDerProgramListXml,
            getItems: (result) => result.derPrograms,
        });

        // Include the child reads in the poll so a slow older response
        // cannot overwrite a more recent default for the same link.
        const result: DerProgramListData = [];

        for (const program of data.derPrograms) {
            signal.throwIfAborted();
            const defaultDerControlLink = program.defaultDerControlLink;

            // Energex can return 204 on a linked default. Preserve
            // the link so discovery can distinguish that from removal.
            const defaultDerControlXml = defaultDerControlLink
                ? await client.get(defaultDerControlLink.href, {
                      signal,
                  })
                : undefined;

            const defaultDerControl = defaultDerControlXml
                ? parseDefaultDERControlXml(defaultDerControlXml)
                : undefined;

            signal.throwIfAborted();
            const derControlList = program.derControlListLink
                ? await getListAll({
                      client,
                      url: program.derControlListLink.href,
                      options: {
                          signal,
                      },
                      parseXml: parseDerControlListXml,
                      getItems: (result) => result.derControls,
                  })
                : undefined;

            result.push({
                program,
                defaultDerControl,
                derControls: derControlList?.derControls,
            });
        }

        return { pollRate: data.pollRate, programs: result };
    }
}
