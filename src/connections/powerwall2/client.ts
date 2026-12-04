import * as https from 'node:https';
import type { Logger } from 'pino';
import got, { HTTPError, type Got } from 'got';
import * as v from 'valibot';
import { getHttpAgentOptions } from '../../helpers/httpAgentOptions.js';
import { pinoLogger } from '../../helpers/logger.js';
import { sanitizeRequestError } from '../../helpers/sanitizeRequestError.js';
import {
    meterAggregatesSchema,
    metersSiteSchema,
    systemStatusSoeSchema,
} from './api.js';

type CachedToken = { type: 'cached'; value: string };

export class Powerwall2Client {
    private readonly logger: Logger;
    private readonly httpClient: Got;
    private readonly password: string;
    private token:
        | { type: 'none' }
        | { type: 'fetching'; promise: Promise<CachedToken> }
        | CachedToken = { type: 'none' };

    constructor({
        ip,
        password,
        timeoutSeconds,
    }: {
        ip: string;
        password: string;
        timeoutSeconds: number;
    }) {
        this.password = password;

        this.logger = pinoLogger.child({ module: 'Powerwall2' });

        this.httpClient = got.extend({
            prefixUrl: `https://${ip}`,
            agent: {
                https: new https.Agent({
                    ...getHttpAgentOptions(),
                    rejectUnauthorized: false,
                }),
            },
            timeout: { request: timeoutSeconds * 1000 || undefined },
            retry: { limit: 0 },
        });

        // prefetch token
        void this.getToken().catch(() => {
            // noop, will retry on next request
        });
    }

    public async getMeterAggregates({ signal }: { signal: AbortSignal }) {
        const response = await this.get('api/meters/aggregates', signal);

        const data = v.parse(meterAggregatesSchema, response);

        return data;
    }

    public async getSoe({ signal }: { signal: AbortSignal }) {
        const response = await this.get('api/system_status/soe', signal);

        const data = v.parse(systemStatusSoeSchema, response);

        return data;
    }

    public async getMetersSite({ signal }: { signal: AbortSignal }) {
        const response = await this.get('api/meters/site', signal);

        const data = v.parse(metersSiteSchema, response);

        return data;
    }

    private async getToken(): Promise<CachedToken> {
        switch (this.token.type) {
            case 'cached':
                return this.token;
            case 'fetching':
                return this.token.promise;
            case 'none': {
                const promise = (async () => {
                    try {
                        const response = await this.httpClient
                            .post('api/login/Basic', {
                                json: {
                                    username: 'customer',
                                    // the email doesn't seem to actually matter when logging in as customer
                                    email: 'a@a.com',
                                    password: this.password,
                                },
                            })
                            .json();

                        const { token } = v.parse(
                            v.object({ token: v.string() }),
                            response,
                        );

                        const cachedToken: CachedToken = {
                            type: 'cached',
                            value: token,
                        };
                        this.token = cachedToken;

                        return cachedToken;
                    } catch (error) {
                        this.logger.error(
                            { error: sanitizeRequestError(error) },
                            'Powerwall2 login error',
                        );

                        this.token = { type: 'none' };

                        throw new Error(`Powerwall2 get token error`);
                    }
                })();

                this.token = { type: 'fetching', promise };

                return promise;
            }
        }
    }

    private async get(
        url: string,
        signal: AbortSignal,
        canRefreshToken = true,
    ): Promise<unknown> {
        const token = await this.getToken();
        try {
            return await this.httpClient
                .get(url, {
                    signal,
                    headers: { Cookie: `AuthCookie=${token.value}` },
                })
                .json();
        } catch (error) {
            if (error instanceof HTTPError) {
                this.logger.error(
                    sanitizeRequestError(error),
                    'Powerwall2 API get error',
                );

                // permissions error
                const status = error.response.statusCode;
                if (canRefreshToken && status >= 400 && status < 500) {
                    // Reuse a refresh already started by another request.
                    if (this.token === token) {
                        this.logger.info('Refreshing Powerwall2 token');
                        this.token = { type: 'none' };
                    }

                    this.logger.info('Retrying Powerwall2 API get');
                    return this.get(url, signal, false);
                }
            }

            throw error;
        }
    }
}
