/**
 * 校验与 lint 的问题条目。message 是中文源文案（msg() 收集，en / ja 在 shared/i18n/locales/{en,ja}/ontology.ts），
 * 显示时 t(message, params)。path 指向定义里的位置，例如 "types.campaign.properties.status"。
 */
export type IssueSeverity = "error" | "warn";
export type Issue = {
  code: string;
  severity: IssueSeverity;
  path: string;
  message: string;
  params?: Record<string, string | number>;
};

export const issue = (code: string, path: string, message: string, params?: Issue["params"], severity: IssueSeverity = "error"): Issue =>
  params ? { code, severity, path, message, params } : { code, severity, path, message };

export const hasErrors = (issues: Issue[]) => issues.some((i) => i.severity === "error");
