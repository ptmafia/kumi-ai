// 机器可读参考原样公开：/agent/mcp.json、/agent/openapi.json、/agent/errors.json、/agent/limits.json …（数据来自 src/generated/，
// 由主项目 npm run gen:help-ref 从代码生成）。/agent/index.json 列出全部文件，/agent/pages.json 是全站页面清单。
import type { APIRoute, GetStaticPaths } from "astro";
import { AGENT_FILES } from "../../reference";

export const getStaticPaths: GetStaticPaths = () => Object.keys(AGENT_FILES).map((file) => ({ params: { file } }));

export const GET: APIRoute = ({ params }) =>
  new Response(JSON.stringify(AGENT_FILES[params.file!], null, 2), { headers: { "Content-Type": "application/json; charset=utf-8" } });
