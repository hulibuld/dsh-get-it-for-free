// 建一张黑名单，整条链路就废了（华为云 CodeArts 就是这么把带宿主 UA 的请求判成 403 的）。
export const APP_USER_AGENT = 'axios/1.7.7'