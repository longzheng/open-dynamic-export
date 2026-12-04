import { RequestError } from 'got';

export function sanitizeRequestError(error: unknown): unknown {
    if (!(error instanceof RequestError)) {
        return error;
    }

    return {
        message: error.message,
        code: error.code,
        method: error.options.method,
        url: error.options.url?.toString(),
        statusCode: error.response?.statusCode,
    };
}
