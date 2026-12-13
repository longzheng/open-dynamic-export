import { Agent as HttpAgent } from 'node:http';
import * as https from 'node:https';
import { createHash } from 'node:crypto';
import EventEmitter from 'node:events';
import got, { HTTPError, type Got } from 'got';
import { parseStringPromise } from 'xml2js';
import { getHttpAgentOptions } from '../helpers/httpAgentOptions.js';
import { numberToHex } from '../helpers/number.js';
import {
    getCertificateFingerprint,
    getCertificateLfdi,
    getCertificateSfdi,
} from './helpers/cert.js';
import type { RoleFlagsType } from './models/roleFlagsType.js';

const USER_AGENT = 'open-dynamic-export';
const SERVER_ERROR_STATUS_CODES = Array.from(
    { length: 100 },
    (_, i) => 500 + i,
);
const RETRYABLE_STATUS_CODES = [429, ...SERVER_ERROR_STATUS_CODES];
const EVENT_RESPONSE_RETRYABLE_STATUS_CODES = Array.from(
    { length: 200 },
    (_, i) => 400 + i,
).filter((statusCode) => statusCode !== 403);

export type SEP2RequestOptions = {
    signal?: AbortSignal;
    searchParams?: Record<string, string>;
};

export type SEP2PostOptions = SEP2RequestOptions & {
    retry?:
        | 'idempotent'
        | {
              until: Date;
              eventStarted?: boolean;
              onRetry?: (nextAttempt: Date) => Promise<void>;
          };
};

// the server responds with 403 Forbidden when our certificate may no longer
// access a resource, which happens when the server forgets our EndDevice
// registration (for example when a CSIP-AUS test harness finalises a run)
export type SEP2ClientEvents = {
    forbiddenError: [HTTPError];
};

export class SEP2Client extends EventEmitter<SEP2ClientEvents> {
    public readonly host: string;
    public readonly pen: string;
    public readonly lfdi: string;
    public readonly sfdi: string;
    private readonly httpClient: Got;

    constructor({
        host,
        cert,
        key,
        pen,
    }: {
        host: string;
        cert: string;
        key: string;
        pen: string;
    }) {
        super();

        this.host = host;
        this.pen = pen.padStart(8, '0');

        const certificateFingerprint = getCertificateFingerprint(cert);

        this.lfdi = getCertificateLfdi(certificateFingerprint);
        this.sfdi = getCertificateSfdi(certificateFingerprint);

        const agentOptions = getHttpAgentOptions();
        this.httpClient = got.extend({
            headers: {
                'User-Agent': USER_AGENT,
                Accept: 'application/sep+xml',
                'Content-Type': 'application/sep+xml',
            },
            agent: {
                http: new HttpAgent(agentOptions),
                https: new https.Agent({
                    ...agentOptions,
                    cert,
                    key,
                    // the device certificate will have the full chain
                    ca: cert,
                    // the IEEE 2030.5 certificate may be untrusted or have no matching hostname
                    rejectUnauthorized: false,
                    checkServerIdentity: () => undefined,
                }),
            },
            hooks: {
                beforeError: [
                    (error) => {
                        if (
                            error instanceof HTTPError &&
                            error.response.statusCode === 403
                        ) {
                            this.emit('forbiddenError', error);
                        }
                        return error;
                    },
                ],
            },
        });
    }

    async get(link: string, options?: SEP2RequestOptions): Promise<unknown> {
        const response = await this.request('GET', link, options);

        return await parseStringPromise(response.body);
    }

    async post(link: string, body: string, options?: SEP2PostOptions) {
        return await this.request('POST', link, options, body);
    }

    async put(link: string, body: string, options?: SEP2RequestOptions) {
        return await this.request('PUT', link, options, body);
    }

    private request(
        method: 'GET' | 'POST' | 'PUT',
        link: string,
        { signal, searchParams, retry }: SEP2PostOptions = {},
        body?: string,
    ) {
        const url = new URL(`${this.host}${link}`);
        for (const [name, value] of Object.entries(searchParams ?? {})) {
            url.searchParams.append(name, value);
        }

        const retryUntil =
            typeof retry === 'object' ? retry.until.getTime() : undefined;
        let statusCodes = RETRYABLE_STATUS_CODES;
        if (typeof retry === 'object' && retry.eventStarted) {
            statusCodes = EVENT_RESPONSE_RETRYABLE_STATUS_CODES;
        } else if (method === 'POST' && !retry) {
            // Ordinary POSTs can retry transport errors, but only an explicit
            // opt-in permits sending them again after an HTTP error response.
            statusCodes = [];
        }

        return this.httpClient(url, {
            method,
            body,
            signal,
            ...(retryUntil !== undefined && {
                timeout: { request: 15_000 },
                hooks: {
                    beforeRetry: [
                        () => {
                            // The process may have been suspended while Got waited.
                            if (Date.now() >= retryUntil) {
                                throw new Error(
                                    'DERControl response retry window expired',
                                );
                            }
                        },
                    ],
                },
            }),
            retry: {
                ...(retryUntil !== undefined && {
                    maxRetryAfter: Infinity,
                    errorCodes: [
                        ...(got.defaults.options.retry.errorCodes ?? []),
                        'EHOSTUNREACH',
                        'ENETDOWN',
                        'EHOSTDOWN',
                    ],
                }),
                limit: retryUntil === undefined ? 5 : Infinity,
                methods: ['GET', 'POST', 'PUT'],
                statusCodes,
                calculateDelay: async ({ attemptCount, retryAfter }) => {
                    // CSIP-AUS v1.2 §8.2 recommends at least ten seconds between attempts.
                    const base = retryUntil === undefined ? 100 : 5_000;
                    const backoff = Math.min(2 ** attemptCount * base, 30_000);
                    const jitter = 1 + Math.random() * 0.2;
                    if (typeof retry !== 'object') {
                        return Math.max(backoff, retryAfter ?? 0) * jitter;
                    }
                    // Jitter the local backoff only. Extending Retry-After
                    // could unnecessarily push a response past its deadline.
                    const delay = Math.max(backoff * jitter, retryAfter ?? 0);
                    const nextAttempt = new Date(Date.now() + Math.ceil(delay));
                    if (nextAttempt >= retry.until) return 0;
                    await retry.onRetry?.(nextAttempt);
                    return Date.now() >= retry.until.getTime()
                        ? 0
                        : Math.max(1, nextAttempt.getTime() - Date.now());
                },
            },
        });
    }

    // From the SEP2 Client Handbook
    // A suggested naming pattern for the Usage Point mRID(s) could include a truncated LFDI with the role flags, in addition to a PEN
    generateUsagePointMrid(lfdi: string, roleFlags: RoleFlagsType) {
        return `${lfdi.substring(0, 22)}${numberToHex(roleFlags).padStart(2, '0')}${this.pen}`;
    }

    // From the SEP2 Client Handbook
    // The mRID of each MeterReading needs to be unique for that EndDevice
    // hash the description to generate a consistent mRID for the "type" of MeterReadingMrid
    generateMeterReadingMrid({
        description,
        roleFlags,
    }: {
        description: string;
        roleFlags: RoleFlagsType;
    }) {
        return `${createHash('sha256').update(description).digest('hex').substring(0, 22).toUpperCase()}${numberToHex(roleFlags).padStart(2, '0')}${this.pen}`;
    }
}

// default polling and post rates for resources
// extracted from page 16 of SEP2 Client Handbook
export const defaultPollPushRates = {
    deviceCapabilityPoll: 300,
    endDeviceListPoll: 300,
    functionSetAssignmentsListPoll: 300,
    derProgramListPoll: 300,
    mirrorUsagePointPush: 300,
} as const;
