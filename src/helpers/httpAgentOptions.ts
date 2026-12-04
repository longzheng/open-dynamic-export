export function getHttpAgentOptions() {
    const {
        HTTP_PROXY,
        HTTPS_PROXY,
        NO_PROXY,
        http_proxy,
        https_proxy,
        no_proxy,
    } = process.env;

    return {
        keepAlive: true,
        proxyEnv: {
            HTTP_PROXY,
            HTTPS_PROXY,
            NO_PROXY,
            http_proxy,
            https_proxy,
            no_proxy,
        },
    };
}
