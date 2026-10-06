declare const outbound: { fetch(request: Request, env: { allow?: string }): Promise<Response> };
export default outbound;
