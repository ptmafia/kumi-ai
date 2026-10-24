// WP12（服务端闸改原话引证）的 E-repro 判法：tests/fixtures/lang-repro/wp12.json 的 check.kind → 判法，由 tests/lang-wp2-repro.test.ts 登记调用。
// 每个判法用审计例句的原文当用户的话 / 模型参数，走服务端同一套核对（userQuote 原话匹配、目录 id、结构标识），返回问题（空数组 = 通过）。
import { automationRefusedInBuild } from "../shared/automation-intent.ts";
import { appBuildTitle } from "../shared/session-title.ts";
import * as sessionTitle from "../shared/session-title.ts";
import { ApiError } from "../server/store";
import { regionsFromUser } from "../server/ontology/signals/tools.ts";
import { EDIT_CONTEXT_PARAMS } from "../server/ontology/context/tools.ts";
import { isUploadRef, linkSourceFailure } from "../server/ontology/builder-tools.ts";
import { recommendMcpTools } from "../server/engine/mcp-build-tools.ts";

type C = Record<string, any>;

export const WP12_CHECKERS: Record<string, (c: C) => string[]> = {
  /** #17：搭建里建自动化 / 规则，带用户原话就放行；原话不在用户的话里退回 quote_not_found */
  wp12_build_gate: (c) => {
    const r = automationRefusedInBuild(c.quote, c.texts, "ontology");
    const out: string[] = [];
    if (r) out.push(`带原话却被拒：${r.code}`);
    const wrong = automationRefusedInBuild(c.wrongQuote, c.texts, "ontology");
    if (wrong?.code !== "quote_not_found") out.push(`原话不在用户的话里却是 ${wrong?.code ?? "放行"}`);
    return out;
  },
  /** #83：地区带 userQuote，按原话核对，译名不算没说过 */
  wp12_region: (c) => {
    const said = regionsFromUser(c.regions, c.texts);
    const miss = (c.regions as { name: string }[]).filter((r) => !said.has(r.name)).map((r) => r.name);
    return miss.length ? [`判成用户没说过：${miss.join(",")}`] : [];
  },
  /** #115：编辑背景条目只核对 id，title 不必填、不比对 */
  wp12_context_id: () => {
    const item = (EDIT_CONTEXT_PARAMS as any).properties.changes.items;
    return (item.required ?? []).includes("title") ? ["title 还是必填（拿来核对 id）"] : [];
  },
  /** #116：上传文件只认 up_* id；别的名字照集成查，查不到附上「上传的表格用 linkTo」 */
  wp12_upload_ref: (c) => {
    const out: string[] = [];
    if (isUploadRef(c.integration)) out.push("把自然语言的「文件」当成了上传标识");
    if (!isUploadRef(c.uploadId)) out.push("没认出上传附件的 id");
    const e = linkSourceFailure(new ApiError(400, "还没有集成 {name}", { params: { name: c.integration }, code: "integration_missing" }));
    if (!e || !/propose_type_from_data/.test(e.message)) out.push(`查不到集成时没给上传表格的说明：${e?.message ?? "null"}`);
    return out;
  },
  /** #134：应用名由 start_build 的 name 给（服务端不按句式从描述里认） */
  wp12_app_name: (c) => {
    const out: string[] = [];
    if ("appNameIn" in sessionTitle) out.push("还在按句式认应用名");
    const got = appBuildTitle(c.description, c.name);
    if (got !== c.name) out.push(`会话名是 ${got}`);
    return out;
  },
  /** #142：MCP 工具的相关性由模型选，服务端默认推荐只读的 */
  wp12_mcp_tools: (c) => {
    const got = recommendMcpTools(c.tools).recommended;
    return JSON.stringify(got) === JSON.stringify(c.recommended) ? [] : [`推荐 ${JSON.stringify(got)}`];
  },
};
