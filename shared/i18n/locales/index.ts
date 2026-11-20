// 汇总各模块字典。新增模块：在 en/ 与 ja/ 下各建一个同名文件，再加到这里。
import en_common from "./en/common.ts";
import en_app from "./en/app.ts";
import en_components from "./en/components.ts";
import en_auth from "./en/auth.ts";
import en_home from "./en/home.ts";
import en_sessions from "./en/sessions.ts";
import en_conversation from "./en/conversation.ts";
import en_agents from "./en/agents.ts";
import en_connections from "./en/connections.ts";
import en_assets from "./en/assets.ts";
import en_apps from "./en/apps.ts";
import en_settings from "./en/settings.ts";
import en_server from "./en/server.ts";
import en_evals from "./en/evals.ts";
import en_cards from "./en/cards.ts";
import en_reviews from "./en/reviews.ts";
import en_mention from "./en/mention.ts";
import en_agentCreate from "./en/agentCreate.ts";
import en_tables from "./en/tables.ts";
import en_ontology from "./en/ontology.ts";
import en_billing from "./en/billing.ts";
import ja_common from "./ja/common.ts";
import ja_app from "./ja/app.ts";
import ja_components from "./ja/components.ts";
import ja_auth from "./ja/auth.ts";
import ja_home from "./ja/home.ts";
import ja_sessions from "./ja/sessions.ts";
import ja_conversation from "./ja/conversation.ts";
import ja_agents from "./ja/agents.ts";
import ja_connections from "./ja/connections.ts";
import ja_assets from "./ja/assets.ts";
import ja_apps from "./ja/apps.ts";
import ja_settings from "./ja/settings.ts";
import ja_server from "./ja/server.ts";
import ja_evals from "./ja/evals.ts";
import ja_cards from "./ja/cards.ts";
import ja_reviews from "./ja/reviews.ts";
import ja_mention from "./ja/mention.ts";
import ja_agentCreate from "./ja/agentCreate.ts";
import ja_tables from "./ja/tables.ts";
import ja_ontology from "./ja/ontology.ts";
import ja_billing from "./ja/billing.ts";
import en_memory from "./en/memory.ts";
import ja_memory from "./ja/memory.ts";
import en_assistant from "./en/assistant.ts";
import ja_assistant from "./ja/assistant.ts";
import en_automations from "./en/automations.ts";
import ja_automations from "./ja/automations.ts";
import en_mcp from "./en/mcp.ts";
import ja_mcp from "./ja/mcp.ts";
import en_mcpUi from "./en/mcpUi.ts";
import ja_mcpUi from "./ja/mcpUi.ts";
import en_today from "./en/today.ts";
import ja_today from "./ja/today.ts";
import en_fastAnswer from "./en/fastAnswer.ts";
import ja_fastAnswer from "./ja/fastAnswer.ts";
import en_uiConfig from "./en/uiConfig.ts";
import ja_uiConfig from "./ja/uiConfig.ts";
import en_officialModules from "./en/officialModules.ts";
import ja_officialModules from "./ja/officialModules.ts";
import en_landingPages from "./en/landingPages.ts";
import en_images from "./en/images.ts";
import ja_landingPages from "./ja/landingPages.ts";
import ja_images from "./ja/images.ts";
import en_designSpec from "./en/designSpec.ts";
import ja_designSpec from "./ja/designSpec.ts";
import en_imageGen from "./en/imageGen.ts";
import en_plans from "./en/plans.ts";
import ja_imageGen from "./ja/imageGen.ts";
import ja_plans from "./ja/plans.ts";
import en_lpEditor from "./en/lpEditor.ts";
import ja_lpEditor from "./ja/lpEditor.ts";
import en_lpFigma from "./en/lpFigma.ts";
import ja_lpFigma from "./ja/lpFigma.ts";
import en_lpPages from "./en/lpPages.ts";
import ja_lpPages from "./ja/lpPages.ts";
import en_formsPublish from "./en/formsPublish.ts";
import ja_formsPublish from "./ja/formsPublish.ts";
import en_onboarding from "./en/onboarding.ts";
import ja_onboarding from "./ja/onboarding.ts";
import en_decisions from "./en/decisions.ts";
import ja_decisions from "./ja/decisions.ts";
import en_learn from "./en/learn.ts";
import ja_learn from "./ja/learn.ts";
import en_suggestions from "./en/suggestions.ts";
import ja_suggestions from "./ja/suggestions.ts";

const merge = (...ds: Record<string, string>[]) => Object.assign({}, ...ds) as Record<string, string>;
export const MODULES = ["common", "app", "components", "auth", "home", "sessions", "conversation", "agents", "connections", "assets", "apps", "settings", "server", "evals", "cards", "reviews", "mention", "agentCreate", "tables", "ontology", "billing", "memory", "assistant", "automations", "mcp", "mcpUi", "today", "fastAnswer", "uiConfig", "onboarding", "decisions", "learn", "suggestions", "officialModules", "formsPublish", "landingPages", "lpFigma", "lpEditor", "lpPages", "images", "designSpec", "imageGen", "plans"] as const;
export const DICTS: Record<"en" | "ja", Record<string, string>> = {
  en: merge(en_common, en_app, en_components, en_auth, en_home, en_sessions, en_conversation, en_agents, en_connections, en_assets, en_apps, en_settings, en_server, en_evals, en_cards, en_reviews, en_mention, en_agentCreate, en_tables, en_ontology, en_billing, en_memory, en_assistant, en_automations, en_mcp, en_mcpUi, en_today, en_fastAnswer, en_uiConfig, en_onboarding, en_decisions, en_learn, en_suggestions, en_officialModules, en_formsPublish, en_landingPages, en_lpFigma, en_lpEditor, en_lpPages, en_images, en_designSpec, en_imageGen, en_plans),
  ja: merge(ja_common, ja_app, ja_components, ja_auth, ja_home, ja_sessions, ja_conversation, ja_agents, ja_connections, ja_assets, ja_apps, ja_settings, ja_server, ja_evals, ja_cards, ja_reviews, ja_mention, ja_agentCreate, ja_tables, ja_ontology, ja_billing, ja_memory, ja_assistant, ja_automations, ja_mcp, ja_mcpUi, ja_today, ja_fastAnswer, ja_uiConfig, ja_onboarding, ja_decisions, ja_learn, ja_suggestions, ja_officialModules, ja_formsPublish, ja_landingPages, ja_lpFigma, ja_lpEditor, ja_lpPages, ja_images, ja_designSpec, ja_imageGen, ja_plans),
};
/** 按模块（静态检查用：同一条源文案不能在一个语言的两个模块里给出不同译文） */
export const BY_MODULE: Record<"en" | "ja", Record<string, Record<string, string>>> = {
  en: { common: en_common, app: en_app, components: en_components, auth: en_auth, home: en_home, sessions: en_sessions, conversation: en_conversation, agents: en_agents, agentCreate: en_agentCreate, connections: en_connections, assets: en_assets, apps: en_apps, settings: en_settings, server: en_server, evals: en_evals, cards: en_cards, reviews: en_reviews, mention: en_mention, tables: en_tables, ontology: en_ontology, billing: en_billing, memory: en_memory, assistant: en_assistant, automations: en_automations, mcp: en_mcp, mcpUi: en_mcpUi, fastAnswer: en_fastAnswer, uiConfig: en_uiConfig, onboarding: en_onboarding, decisions: en_decisions, learn: en_learn, suggestions: en_suggestions, officialModules: en_officialModules, formsPublish: en_formsPublish, landingPages: en_landingPages, lpFigma: en_lpFigma, lpEditor: en_lpEditor, lpPages: en_lpPages, images: en_images, designSpec: en_designSpec, imageGen: en_imageGen, plans: en_plans },
  ja: { common: ja_common, app: ja_app, components: ja_components, auth: ja_auth, home: ja_home, sessions: ja_sessions, conversation: ja_conversation, agents: ja_agents, agentCreate: ja_agentCreate, connections: ja_connections, assets: ja_assets, apps: ja_apps, settings: ja_settings, server: ja_server, evals: ja_evals, cards: ja_cards, reviews: ja_reviews, mention: ja_mention, tables: ja_tables, ontology: ja_ontology, billing: ja_billing, memory: ja_memory, assistant: ja_assistant, automations: ja_automations, mcp: ja_mcp, mcpUi: ja_mcpUi, fastAnswer: ja_fastAnswer, uiConfig: ja_uiConfig, onboarding: ja_onboarding, decisions: ja_decisions, learn: ja_learn, suggestions: ja_suggestions, officialModules: ja_officialModules, formsPublish: ja_formsPublish, landingPages: ja_landingPages, lpFigma: ja_lpFigma, lpEditor: ja_lpEditor, lpPages: ja_lpPages, images: ja_images, designSpec: ja_designSpec, imageGen: ja_imageGen, plans: ja_plans },
};
