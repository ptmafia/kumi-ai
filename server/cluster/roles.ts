// 按角色部署（设计 docs/superpowers/specs/2026-11-19-plan-and-assets-design.md §13「服务拆分评估」）：同一个镜像，KUMI_ROLES 决定这个节点做什么。
//   - web：界面与登录用户的接口（/api/*、/mcp、OAuth、实时推送）；
//   - worker：Agent 运行、定时任务、重计算任务（落地页编译、图片转换……）与其余后台循环；
//   - public：匿名的公开端（表单填写页 /f/*、落地页托管 /s/*、信标与匿名提交 /api/public/*）。
// 逗号分隔，缺省 all（三种都做，和拆分之前完全一样）。节点只挂自己角色的路由、监听与后台循环（server/index.ts）。
// 设了非 all 的角色或 KUMI_MULTI_NODE=1 就是多节点模式：启动时要求对象存储、主密钥、实例号都来自环境（multiNodeConfigErrors）。
export type Role = "web" | "worker" | "public";
export const ROLES: readonly Role[] = ["web", "worker", "public"];

type Env = Record<string, string | undefined>;

/** 解析 KUMI_ROLES；空 / all = 全部。认不出的名字放进 unknown（启动校验报错） */
export function parseRoles(raw: string | undefined): { roles: Set<Role>; unknown: string[]; all: boolean } {
  const parts = String(raw ?? "")
    .split(",")
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
  if (!parts.length || parts.includes("all")) return { roles: new Set(ROLES), unknown: parts.filter((p) => p !== "all" && !ROLES.includes(p as Role)), all: true };
  const roles = new Set<Role>();
  const unknown: string[] = [];
  for (const p of parts) (ROLES.includes(p as Role) ? roles.add(p as Role) : unknown.push(p));
  return { roles, unknown, all: ROLES.every((r) => roles.has(r)) };
}

let current: Set<Role> | null = null;

/** 这个节点的角色（第一次用时按 KUMI_ROLES 算） */
export function nodeRoles(): Set<Role> {
  return (current ??= parseRoles(process.env.KUMI_ROLES).roles);
}

export const hasRole = (r: Role): boolean => nodeRoles().has(r);

/** 测试用：换角色（传 null = 下次按环境变量重算） */
export function _setRolesForTests(roles: Role[] | null): void {
  current = roles ? new Set(roles) : null;
}

/** 多节点模式：KUMI_MULTI_NODE=1，或 KUMI_ROLES 不是 all */
export function isMultiNode(env: Env = process.env): boolean {
  return env.KUMI_MULTI_NODE === "1" || !parseRoles(env.KUMI_ROLES).all;
}

/**
 * 多节点模式的启动校验（server/config.ts 调用）：各节点不共享磁盘，所以
 *   - 数据库必须是 PostgreSQL（sqlite 只能单机）；
 *   - 对象存储必须是 s3（fs 驱动写在本机 DATA_DIR，别的节点读不到）；
 *   - 主密钥必须由 KUMI_ENCRYPTION_KEY 注入（缺省的密钥文件在本机 DATA_DIR，各节点会各生成一把，互相解不开）；
 *   - 实例号必须由 INSTANCE_ID 注入（缺省值存在本机 DATA_DIR）。
 */
export function multiNodeConfigErrors(env: Env = process.env): string[] {
  const errors: string[] = [];
  const parsed = parseRoles(env.KUMI_ROLES);
  if (parsed.unknown.length) errors.push(`KUMI_ROLES 只能是 all，或 web / worker / public 的逗号组合（认不出：${parsed.unknown.join(", ")}）`);
  if (!parsed.roles.size) errors.push("KUMI_ROLES 至少要有一个角色");
  if (!isMultiNode(env)) return errors;
  const has = (k: string) => String(env[k] ?? "").trim() !== "";
  const why = env.KUMI_MULTI_NODE === "1" ? "KUMI_MULTI_NODE=1" : `KUMI_ROLES=${env.KUMI_ROLES}`;
  if (!/^postgres(ql)?:\/\//.test(String(env.DATABASE_URL ?? "").trim())) errors.push(`多节点部署（${why}）必须用 PostgreSQL：设置 DATABASE_URL=postgres://…（sqlite 只能单机运行）`);
  if (String(env.BLOB_STORE ?? "").trim() !== "s3") errors.push(`多节点部署（${why}）必须把对象存储设为 s3（BLOB_STORE=s3 + BLOB_S3_*）：fs 存在本机 DATA_DIR，别的节点读不到`);
  if (!has("KUMI_ENCRYPTION_KEY")) errors.push(`多节点部署（${why}）必须用 KUMI_ENCRYPTION_KEY 注入主密钥：缺省的密钥文件在本机 DATA_DIR，各节点会各生成一把，存下的凭据互相解不开`);
  if (!has("INSTANCE_ID")) errors.push(`多节点部署（${why}）必须给每个节点设置唯一且稳定的 INSTANCE_ID：缺省值存在本机 DATA_DIR`);
  return errors;
}
