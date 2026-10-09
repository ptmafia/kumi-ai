// ja 的全部译文（按需加载的分块，见 src/lib/i18nDicts.ts）。新增模块时与 shared/i18n/locales/index.ts 一起加。
import common from "../../shared/i18n/locales/ja/common.ts";
import app from "../../shared/i18n/locales/ja/app.ts";
import components from "../../shared/i18n/locales/ja/components.ts";
import auth from "../../shared/i18n/locales/ja/auth.ts";
import home from "../../shared/i18n/locales/ja/home.ts";
import sessions from "../../shared/i18n/locales/ja/sessions.ts";
import conversation from "../../shared/i18n/locales/ja/conversation.ts";
import agents from "../../shared/i18n/locales/ja/agents.ts";
import connections from "../../shared/i18n/locales/ja/connections.ts";
import assets from "../../shared/i18n/locales/ja/assets.ts";
import apps from "../../shared/i18n/locales/ja/apps.ts";
import settings from "../../shared/i18n/locales/ja/settings.ts";
import server from "../../shared/i18n/locales/ja/server.ts";
import evals from "../../shared/i18n/locales/ja/evals.ts";
import cards from "../../shared/i18n/locales/ja/cards.ts";
import mention from "../../shared/i18n/locales/ja/mention.ts";
import agentCreate from "../../shared/i18n/locales/ja/agentCreate.ts";
export default Object.assign({}, common, app, components, auth, home, sessions, conversation, agents, connections, assets, apps, settings, server, evals, cards, mention, agentCreate) as Record<string, string>;
