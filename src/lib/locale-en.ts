// en 的全部译文（按需加载的分块，见 src/lib/i18nDicts.ts）。新增模块时与 shared/i18n/locales/index.ts 一起加。
import common from "../../shared/i18n/locales/en/common.ts";
import app from "../../shared/i18n/locales/en/app.ts";
import components from "../../shared/i18n/locales/en/components.ts";
import auth from "../../shared/i18n/locales/en/auth.ts";
import home from "../../shared/i18n/locales/en/home.ts";
import sessions from "../../shared/i18n/locales/en/sessions.ts";
import conversation from "../../shared/i18n/locales/en/conversation.ts";
import agents from "../../shared/i18n/locales/en/agents.ts";
import connections from "../../shared/i18n/locales/en/connections.ts";
import assets from "../../shared/i18n/locales/en/assets.ts";
import apps from "../../shared/i18n/locales/en/apps.ts";
import settings from "../../shared/i18n/locales/en/settings.ts";
import server from "../../shared/i18n/locales/en/server.ts";
import evals from "../../shared/i18n/locales/en/evals.ts";
import cards from "../../shared/i18n/locales/en/cards.ts";
import mention from "../../shared/i18n/locales/en/mention.ts";
import agentCreate from "../../shared/i18n/locales/en/agentCreate.ts";
export default Object.assign({}, common, app, components, auth, home, sessions, conversation, agents, connections, assets, apps, settings, server, evals, cards, mention, agentCreate) as Record<string, string>;
