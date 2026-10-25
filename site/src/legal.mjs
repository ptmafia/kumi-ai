// 隐私政策与服务条款（设计 docs/superpowers/specs/2026-10-25-m-design.md G9）：生成 site/privacy*.html、site/terms*.html（中 / 英 / 日）。
// 外部 AI 客户端目录（Claude、ChatGPT）上架必须有公开的隐私政策与条款；Kumi 的授权页页脚也链到它们（KUMI_PRIVACY_URL / KUMI_TERMS_URL）。
// 这是草稿：运营主体、联系邮箱、生效日期由发布的人填，法务过目后再上线。用法：
//   KUMI_LEGAL_ENTITY='<公司全称>' KUMI_LEGAL_EMAIL=privacy@<域名> KUMI_LEGAL_DATE=2026-11-01 node site/src/legal.mjs
// 没给时用醒目的占位（〔运营主体〕〔联系邮箱〕〔生效日期〕），发布前必须替换。自包含：无脚本、无外部资源。
import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const SITE = join(dirname(fileURLToPath(import.meta.url)), "..");
const E = process.env;
const fill = {
  zh: { entity: E.KUMI_LEGAL_ENTITY || "〔运营主体〕", email: E.KUMI_LEGAL_EMAIL || "〔联系邮箱〕", date: E.KUMI_LEGAL_DATE || "〔生效日期〕" },
  en: { entity: E.KUMI_LEGAL_ENTITY || "[Operator]", email: E.KUMI_LEGAL_EMAIL || "[contact email]", date: E.KUMI_LEGAL_DATE || "[effective date]" },
  ja: { entity: E.KUMI_LEGAL_ENTITY || "〔運営者〕", email: E.KUMI_LEGAL_EMAIL || "〔連絡先メール〕", date: E.KUMI_LEGAL_DATE || "〔施行日〕" },
};

/** 一篇：标题 + 生效日期 + 若干节（h2 + 段落 / 列表） */
const PRIVACY = {
  en: (f) => ({
    title: "Privacy Policy",
    intro: `This policy explains what personal data ${f.entity} ("we") processes when you use Kumi — the web app, its API, and Kumi's connection for external AI clients such as Claude and ChatGPT — why, who receives it, how long we keep it, and what you can do about it. Questions: ${f.email}.`,
    sections: [
      ["Data we collect", [
        "Account data: your name, email address, a one-way hash of your password, interface language and time zone.",
        "Workspace content you or your teammates put into Kumi: conversations, files, tables, pages, apps, the business definitions (metrics, object types), context records (for example a featured product), memory, automations and rules.",
        "Data from platforms you connect (for example ad platforms or your store): campaign, spend, conversion and order data that Kumi fetches when you ask. Credentials for those connections are stored encrypted and never shown back.",
        "Usage and billing data: plan, credits used, invoices.",
        "Security and audit data: IP address and browser information at sign-in, and an audit log of changes (who did what, when).",
        "External AI client connections: the client's name and the web address it returns to, the workspace and permissions you granted, when you granted them, and a record of each tool call (tool name, time, success). We do not receive your chat history, memory or files in that client — only the arguments it sends when it calls a Kumi tool.",
      ]],
      ["How we use it", [
        "To provide Kumi: answer questions with your team's definitions, run automations and rules, and carry out changes you confirm.",
        "To keep it safe: authentication, rate limits, abuse prevention, and the audit log.",
        "To bill you and to support you when you contact us.",
        "We do not sell personal data, show ads, or use your content to train our own models.",
      ]],
      ["Who receives it", [
        "The AI model service selected in your workspace processes the content needed to answer each request. Whether that service keeps or trains on it is governed by its own terms; you choose the service in “Workspace settings → Model connection”.",
        "External AI clients you authorize (for example Claude or ChatGPT) receive the results of the Kumi tools they call — only what you could see yourself in that workspace — and process them with their own models under their own policies.",
        "Platforms you connect receive the changes you confirm (for example a new daily budget).",
        "Service providers that host and run Kumi for us (hosting, an isolated code-execution environment, email delivery), bound by contract to process data only on our instructions.",
        "Authorities, when the law requires it.",
      ]],
      ["Connections from external AI clients", [
        "You choose the workspace and permissions on Kumi's authorization page. Read-only access is always included; letting Kumi do tasks for you and submitting changes are optional.",
        "Every change an external AI client submits waits for your confirmation in Kumi or in a confirmation card, and each decision is written to the audit log.",
        "Disconnect any time in “Workspace settings → Connected apps”; access stops immediately. Workspace owners can also turn off external connections for the whole workspace.",
      ]],
      ["How long we keep it", [
        "Account data: while your account exists.",
        "Workspace content: until you delete it or the workspace; items in the trash are permanently deleted after 30 days; run event details are deleted 90 days after the run ends.",
        "External AI client access: access tokens expire after 1 hour, refresh tokens after 30 days of non-use, and each authorization after at most 180 days. Unconfirmed change requests expire after 24 hours.",
        "Audit log, usage and billing records: kept for the life of the workspace and deleted with it, unless the law requires longer.",
      ]],
      ["Your choices and rights", [
        "See, export or delete your personal memory in “Workspace settings → Personalization”.",
        "Disconnect external AI clients and platform connections at any time.",
        "Workspace owners can delete the workspace and everything in it from “Workspace settings → Data & storage”.",
        `You may ask for access to, correction or deletion of your personal data, or object to processing, by writing to ${f.email}. We answer within 30 days.`,
      ]],
      ["Security", [
        "Credentials are encrypted; passwords and API keys are stored only as one-way hashes; personal data such as phone numbers and email addresses is masked before content is sent to a model; code runs in an isolated environment that cannot reach Kumi's servers or credentials.",
      ]],
      ["Children", ["Kumi is a business tool and is not directed at children under 16."]],
      ["Changes", [`We will post changes here and update the effective date. For material changes we will notify workspace owners in advance.`]],
    ],
  }),
  zh: (f) => ({
    title: "隐私政策",
    intro: `本政策说明你使用 Kumi（网页应用、接口，以及供 Claude、ChatGPT 等外部 AI 客户端连接 Kumi 的服务）时，${f.entity}（以下称「我们」）处理哪些个人信息、为什么处理、交给谁、保留多久，以及你可以怎么做。有问题请写信到 ${f.email}。`,
    sections: [
      ["我们收集的信息", [
        "账号信息：姓名、邮箱、密码的单向哈希、界面语言与时区。",
        "你和同事放进 Kumi 的工作空间内容：会话、文件、数据表、页面、应用、业务口径（指标、对象类型）、背景信息（例如本月主推）、记忆、自动化与规则。",
        "你连接的平台（例如广告平台、店铺）的数据：你提问时 Kumi 取回的活动、花费、转化、订单等数据。这些连接的凭据加密保存，任何接口都不回原文。",
        "用量与账单：套餐、用掉的积分、账单。",
        "安全与审计：登录时的 IP 地址与浏览器信息，以及改动的操作审计（谁、什么时候、做了什么）。",
        "外部 AI 客户端的连接：客户端名称与它的回跳地址、你授权的工作空间与权限、授权时间，以及每一次工具调用的记录（工具名、时间、是否成功）。我们拿不到你在那个客户端里的聊天记录、记忆或文件，只收到它调用 Kumi 工具时传来的参数。",
      ]],
      ["我们怎么用", [
        "提供 Kumi：按团队口径回答问题、运行自动化与规则、执行你确认过的改动。",
        "保障安全：登录验证、限流、防滥用、操作审计。",
        "计费，以及在你联系我们时提供支持。",
        "我们不出售个人信息、不投放广告，也不用你的内容训练我们自己的模型。",
      ]],
      ["我们交给谁", [
        "你工作空间里选用的 AI 模型服务：为回答每个请求处理必要的内容。它是否保存或用于训练，以该服务的条款为准；你在「工作空间设置 → 模型连接」里选择用哪个。",
        "你授权的外部 AI 客户端（例如 Claude、ChatGPT）：收到它调用 Kumi 工具的结果——只限你在这个工作空间里本来就看得到的内容——并按它自己的政策用它的模型处理。",
        "你连接的平台：收到你确认过的改动（例如新的日预算）。",
        "替我们托管与运行 Kumi 的服务商（托管、隔离的代码执行环境、邮件发送），按合同只能按我们的指示处理数据。",
        "法律要求时的主管机关。",
      ]],
      ["外部 AI 客户端的连接", [
        "你在 Kumi 的授权页上选择工作空间和权限。只读总是包含；让 Kumi 替你做事、提交写操作可以不勾。",
        "外部 AI 客户端提交的每一个改动都要等你在 Kumi 或确认卡上确认，每一次决定都写进操作审计。",
        "随时可以在「工作空间设置 → 已连接的外部应用」里断开，立即失效；工作空间所有者也可以关掉整个工作空间的外部连接。",
      ]],
      ["保留多久", [
        "账号信息：账号存在期间。",
        "工作空间内容：直到你删除它或删除工作空间；回收站里的内容 30 天后彻底删除；运行的事件明细在运行结束 90 天后删除。",
        "外部 AI 客户端的访问：访问令牌 1 小时过期，刷新令牌 30 天不用即失效，每次授权最长 180 天；没确认的改动请求 24 小时后失效。",
        "操作审计、用量与账单记录：随工作空间保留、随工作空间删除，法律要求更久的除外。",
      ]],
      ["你可以做什么", [
        "在「工作空间设置 → 个性化」里查看、导出或删除你的个人记忆。",
        "随时断开外部 AI 客户端与平台连接。",
        "工作空间所有者可以在「工作空间设置 → 数据与存储」里删除工作空间及其全部内容。",
        `你可以写信到 ${f.email}，要求查阅、更正、删除你的个人信息，或反对某项处理。我们在 30 天内答复。`,
      ]],
      ["安全", ["凭据加密保存；密码与 API Key 只存单向哈希；手机号、邮箱等个人信息在交给模型之前打码；代码在隔离的执行环境里运行，碰不到 Kumi 的服务端与凭据。"]],
      ["未成年人", ["Kumi 是工作用的工具，不面向 16 岁以下的人。"]],
      ["变更", ["变更会发布在这一页并更新生效日期；重大变更会提前通知工作空间所有者。"]],
    ],
  }),
  ja: (f) => ({
    title: "プライバシーポリシー",
    intro: `本ポリシーは、Kumi（Web アプリ、API、および Claude や ChatGPT などの外部 AI クライアントが Kumi に接続するためのサービス）をご利用いただく際に、${f.entity}（以下「当社」）がどのような個人情報を、何のために処理し、誰に提供し、どれくらいの期間保存するか、またお客様にできることを説明します。お問い合わせは ${f.email} までお送りください。`,
    sections: [
      ["収集する情報", [
        "アカウント情報：氏名、メールアドレス、パスワードの一方向ハッシュ、表示言語とタイムゾーン。",
        "お客様やチームメンバーが Kumi に入れたワークスペースの内容：会話、ファイル、テーブル、ページ、アプリ、ビジネス上の定義（指標、オブジェクトの種類）、背景情報（今月の推し商品など）、メモリ、オートメーションとルール。",
        "接続したプラットフォーム（広告プラットフォームやストアなど）のデータ：質問に応じて Kumi が取得するキャンペーン、費用、コンバージョン、注文などのデータ。接続の認証情報は暗号化して保存し、どの API からも原文を返しません。",
        "利用状況と請求：プラン、使用したクレジット、請求書。",
        "セキュリティと監査：ログイン時の IP アドレスとブラウザ情報、変更の操作ログ（誰が、いつ、何をしたか）。",
        "外部 AI クライアントの接続：クライアント名と戻り先のアドレス、許可したワークスペースと権限、許可した日時、各ツール呼び出しの記録（ツール名、日時、成否）。そのクライアント内の会話履歴、メモリ、ファイルは受け取りません。受け取るのは、Kumi のツールを呼び出すときに送られる引数だけです。",
      ]],
      ["利用目的", [
        "Kumi の提供：チームの定義どおりに質問に答える、オートメーションとルールを実行する、お客様が承認した変更を実行する。",
        "安全の確保：認証、レート制限、不正利用の防止、操作ログ。",
        "請求と、お問い合わせへの対応。",
        "当社は個人情報を販売せず、広告を表示せず、お客様の内容を当社のモデルの学習に使いません。",
      ]],
      ["提供先", [
        "ワークスペースで選んだ AI モデルサービス：各リクエストに答えるために必要な内容を処理します。保存や学習への利用の有無は、そのサービスの規約によります。「ワークスペース設定 → モデル接続」で選べます。",
        "お客様が許可した外部 AI クライアント（Claude、ChatGPT など）：呼び出した Kumi ツールの結果（そのワークスペースでお客様自身が見られる範囲に限ります）を受け取り、自社のポリシーのもとで自社のモデルで処理します。",
        "接続したプラットフォーム：お客様が承認した変更（新しい日予算など）を受け取ります。",
        "当社のために Kumi をホスト・運用する委託先（ホスティング、隔離されたコード実行環境、メール配信）。契約により当社の指示の範囲でのみ処理します。",
        "法令に基づく場合の当局。",
      ]],
      ["外部 AI クライアントの接続", [
        "ワークスペースと権限は Kumi の承認ページで選びます。読み取りは常に含まれ、Kumi への作業の依頼と変更の送信は外せます。",
        "外部 AI クライアントが送る変更は、どれも Kumi または承認カードでお客様が承認するまで実行されず、判断はすべて操作ログに残ります。",
        "「ワークスペース設定 → 接続済みの外部アプリ」でいつでも接続を解除でき、すぐに無効になります。ワークスペースのオーナーは、ワークスペース全体の外部接続をオフにすることもできます。",
      ]],
      ["保存期間", [
        "アカウント情報：アカウントがある間。",
        "ワークスペースの内容：お客様が削除するか、ワークスペースを削除するまで。ゴミ箱の内容は 30 日後に完全に削除し、実行のイベント詳細は実行終了から 90 日後に削除します。",
        "外部 AI クライアントのアクセス：アクセストークンは 1 時間、リフレッシュトークンは 30 日使われないと失効し、1 回の許可は最長 180 日です。承認されなかった変更リクエストは 24 時間で失効します。",
        "操作ログ、利用状況、請求の記録：ワークスペースがある間保存し、ワークスペースとともに削除します（法令でより長い保存が必要な場合を除きます）。",
      ]],
      ["お客様の選択と権利", [
        "「ワークスペース設定 → パーソナライズ」で個人メモリを確認、エクスポート、削除できます。",
        "外部 AI クライアントやプラットフォームとの接続は、いつでも解除できます。",
        "ワークスペースのオーナーは「ワークスペース設定 → データとストレージ」から、ワークスペースとその内容をすべて削除できます。",
        `個人情報の開示、訂正、削除、利用停止は ${f.email} までご連絡ください。30 日以内に回答します。`,
      ]],
      ["セキュリティ", ["認証情報は暗号化して保存し、パスワードと API キーは一方向ハッシュだけを保存します。電話番号やメールアドレスなどの個人情報は、モデルに渡す前にマスクします。コードは隔離された環境で実行され、Kumi のサーバーや認証情報には届きません。"]],
      ["未成年の方", ["Kumi は業務用のツールであり、16 歳未満の方を対象としていません。"]],
      ["変更", ["変更はこのページに掲載し、施行日を更新します。重要な変更は、事前にワークスペースのオーナーへお知らせします。"]],
    ],
  }),
};

const TERMS = {
  en: (f) => ({
    title: "Terms of Service",
    intro: `These terms are an agreement between you (or the organization you act for) and ${f.entity} for the use of Kumi, including Kumi's connection for external AI clients. Questions: ${f.email}.`,
    sections: [
      ["Your account and workspace", ["Keep your sign-in details safe and give accurate information. Workspace owners decide who is a member and what role they have, and are responsible for their members' use of the workspace."]],
      ["Your content", ["You keep all rights to the content and data you put into Kumi or connect to it. You give us permission to process it only to provide Kumi to you, as described in the Privacy Policy. You are responsible for having the right to connect the platforms and data you connect."]],
      ["Changes made through Kumi", ["Kumi only changes things on connected platforms (for example budgets or ad status) after a person with the right role confirms them, in Kumi or in a confirmation card. You are responsible for checking a change before you confirm it. Automations and rules you create run on the schedule and conditions you set."]],
      ["External AI clients", ["When you connect an external AI client (for example Claude or ChatGPT), it acts with the permissions you grant on Kumi's authorization page, limited to what you can do yourself. That client and the model it uses are provided by their own vendors under their own terms. AI-generated answers can be wrong; Kumi computes numbers on the server with your team's definitions and shows how they were computed, but you remain responsible for decisions you make."]],
      ["Acceptable use", ["Do not use Kumi to break the law, to access data you are not allowed to access, to get around rate limits or security controls, to send spam, or to interfere with the service or other customers."]],
      ["Plans, credits and billing", ["Paid plans and credits are described on the pricing page and in “Workspace settings → Plans & billing”. Monthly plans can be cancelled at any time and remain active until the end of the paid period."]],
      ["Availability and changes", ["We work to keep Kumi available but do not guarantee uninterrupted service. We may change features; for changes that materially reduce what you pay for, we will tell workspace owners in advance."]],
      ["Ending", ["You can stop using Kumi and delete your workspace at any time. We may suspend accounts that break these terms, after notice where reasonable."]],
      ["Liability", ["To the extent the law allows, Kumi is provided “as is”, and our total liability is limited to the amounts you paid us in the 12 months before the claim. Nothing in these terms limits liability that cannot be limited by law."]],
      ["Governing law", ["〔Governing law and venue to be set by the operator before publication.〕"]],
    ],
  }),
  zh: (f) => ({
    title: "服务条款",
    intro: `本条款是你（或你所代表的组织）与 ${f.entity} 之间就使用 Kumi（包括供外部 AI 客户端连接 Kumi 的服务）达成的协议。有问题请写信到 ${f.email}。`,
    sections: [
      ["账号与工作空间", ["请妥善保管登录信息、提供真实的信息。工作空间所有者决定谁是成员、是什么角色，并对成员在工作空间里的使用负责。"]],
      ["你的内容", ["你放进 Kumi 或连接到 Kumi 的内容与数据，权利都归你。你授权我们只为向你提供 Kumi 而处理它们，具体见隐私政策。你要确保自己有权连接所连接的平台与数据。"]],
      ["经 Kumi 做出的改动", ["Kumi 只在有相应角色的人在 Kumi 或确认卡上确认之后，才去改连接平台上的东西（例如预算、广告开停）。确认之前请核对改动。你建的自动化与规则按你设定的时间与条件运行。"]],
      ["外部 AI 客户端", ["你连接外部 AI 客户端（例如 Claude、ChatGPT）后，它按你在 Kumi 授权页上授予的权限行事，范围不超过你本人能做的。那个客户端和它使用的模型由各自的提供方按各自的条款提供。AI 生成的回答可能出错；Kumi 在服务端按团队口径算数并写明怎么算的，但据此做出的决定仍由你负责。"]],
      ["使用规范", ["不得用 Kumi 违法、访问你无权访问的数据、绕过限流或安全措施、发送垃圾信息，或干扰服务与其他客户。"]],
      ["套餐、积分与计费", ["付费套餐与积分见价格页和「工作空间设置 → 套餐与账单」。按月套餐可以随时取消，已付的周期结束前照常可用。"]],
      ["可用性与变更", ["我们尽力保持 Kumi 可用，但不保证服务不中断。我们可能调整功能；明显减少你所付费内容的变更，会提前告知工作空间所有者。"]],
      ["终止", ["你可以随时停止使用 Kumi 并删除工作空间。违反本条款的账号，我们可能在合理通知后暂停。"]],
      ["责任限制", ["在法律允许的范围内，Kumi 按「现状」提供，我们的全部责任以索赔前 12 个月内你向我们支付的金额为限。法律规定不得限制的责任不受本条限制。"]],
      ["适用法律", ["〔适用法律与管辖由运营主体在发布前确定。〕"]],
    ],
  }),
  ja: (f) => ({
    title: "利用規約",
    intro: `本規約は、Kumi（外部 AI クライアントが Kumi に接続するためのサービスを含みます）の利用について、お客様（またはお客様が代理する組織）と ${f.entity} との間で定めるものです。お問い合わせは ${f.email} までお送りください。`,
    sections: [
      ["アカウントとワークスペース", ["ログイン情報を安全に管理し、正確な情報をご提供ください。メンバーとその役割はワークスペースのオーナーが決め、オーナーはメンバーによるワークスペースの利用に責任を負います。"]],
      ["お客様の内容", ["Kumi に入れた、または接続した内容とデータの権利はお客様に帰属します。お客様は当社に対し、プライバシーポリシーに記載のとおり、Kumi を提供する目的に限ってそれらを処理することを許諾します。接続するプラットフォームとデータについて、接続する権限があることはお客様の責任とします。"]],
      ["Kumi を通じた変更", ["Kumi が接続先プラットフォームの設定（予算や広告の配信状態など）を変更するのは、適切な役割の人が Kumi または承認カードで承認した後に限られます。承認する前に変更内容をご確認ください。作成したオートメーションとルールは、設定した時刻と条件で動きます。"]],
      ["外部 AI クライアント", ["外部 AI クライアント（Claude、ChatGPT など）を接続すると、そのクライアントは Kumi の承認ページで許可した権限の範囲（お客様自身ができる範囲を超えません）で動作します。クライアントと、それが使うモデルは、それぞれの提供者の規約のもとで提供されます。AI が生成する回答には誤りがありえます。Kumi はチームの定義に沿ってサーバー側で数値を計算し、計算方法を示しますが、それに基づく判断の責任はお客様にあります。"]],
      ["禁止事項", ["法令違反、権限のないデータへのアクセス、レート制限やセキュリティ対策の回避、スパムの送信、サービスや他のお客様への妨害に Kumi を使わないでください。"]],
      ["プラン、クレジット、請求", ["有料プランとクレジットは料金ページと「ワークスペース設定 → プランと請求」に記載しています。月額プランはいつでも解約でき、支払い済みの期間が終わるまで利用できます。"]],
      ["可用性と変更", ["Kumi の可用性の維持に努めますが、中断がないことは保証しません。機能を変更することがあり、お支払いいただいている内容を大きく減らす変更は、事前にワークスペースのオーナーへお知らせします。"]],
      ["終了", ["お客様はいつでも Kumi の利用をやめ、ワークスペースを削除できます。本規約に違反するアカウントは、合理的な通知のうえ停止することがあります。"]],
      ["責任の制限", ["法令で認められる範囲で、Kumi は現状のまま提供され、当社の責任の総額は、請求の前 12 か月間にお客様が当社に支払った金額を上限とします。法令上制限できない責任は、本条の対象外です。"]],
      ["準拠法", ["〔準拠法と管轄は、公開前に運営者が定めます。〕"]],
    ],
  }),
};

const LABELS = {
  zh: { effective: "生效日期", privacy: "隐私政策", terms: "服务条款", home: "Kumi 首页", draft: "草稿：运营主体、联系邮箱与生效日期发布前替换，并经法务审阅。", lang: "zh-CN", file: "" },
  en: { effective: "Effective date", privacy: "Privacy Policy", terms: "Terms of Service", home: "Kumi home", draft: "Draft: operator, contact email and effective date are replaced and the text is reviewed by counsel before publication.", lang: "en", file: "-en" },
  ja: { effective: "施行日", privacy: "プライバシーポリシー", terms: "利用規約", home: "Kumi ホーム", draft: "下書き：運営者、連絡先メール、施行日は公開前に置き換え、法務の確認を受けます。", lang: "ja", file: "-ja" },
};
const HOME = { zh: "index.html", en: "en.html", ja: "ja.html" };
const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
const placeholder = !E.KUMI_LEGAL_ENTITY || !E.KUMI_LEGAL_EMAIL || !E.KUMI_LEGAL_DATE;

function page(kind, lang) {
  const L = LABELS[lang];
  const doc = (kind === "privacy" ? PRIVACY : TERMS)[lang](fill[lang]);
  const other = kind === "privacy" ? "terms" : "privacy";
  const langs = ["zh", "en", "ja"].map((l) => `<a href="${kind}${LABELS[l].file}.html" hreflang="${LABELS[l].lang}" lang="${LABELS[l].lang}"${l === lang ? ' aria-current="page"' : ""}>${{ zh: "中文", en: "English", ja: "日本語" }[l]}</a>`).join("");
  const body = doc.sections
    .map(([h, items]) => `<section><h2>${esc(h)}</h2>${items.length > 1 ? `<ul>${items.map((x) => `<li>${esc(x)}</li>`).join("")}</ul>` : `<p>${esc(items[0])}</p>`}</section>`)
    .join("\n");
  return `<!doctype html>
<html lang="${L.lang}" class="lang-${lang}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(doc.title)} · Kumi</title>
<meta name="description" content="${esc(doc.intro.slice(0, 150))}">
<style>
:root{--canvas:#faf8f4;--surface:#fff;--border-soft:#ebe5da;--ink:#2b2926;--ink-2:#5f5a52;--ink-3:#736b60;--accent:#3b5bdb;--warn-bg:#fbf1e1;--warn-fg:#94621a;--sans:-apple-system,BlinkMacSystemFont,"PingFang SC","Hiragino Sans GB","Microsoft YaHei",system-ui,sans-serif;--serif:"Songti SC","Noto Serif SC","Source Han Serif SC",Georgia,serif}
.lang-en{--sans:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,"Helvetica Neue",Arial,system-ui,sans-serif;--serif:Georgia,"Times New Roman",serif}
.lang-ja{--sans:"Hiragino Sans","Hiragino Kaku Gothic ProN","Noto Sans JP","Yu Gothic UI",Meiryo,system-ui,sans-serif;--serif:var(--sans)}
*{box-sizing:border-box}body{margin:0;background:var(--canvas);color:var(--ink);font:16px/1.75 var(--sans)}
a{color:var(--accent)}a:focus-visible{outline:2px solid var(--accent);outline-offset:3px;border-radius:4px}
header,main,footer{max-width:760px;margin:0 auto;padding:0 24px}
header{display:flex;align-items:center;justify-content:space-between;gap:16px;padding-top:24px;padding-bottom:24px}
header .brand{font:600 20px var(--serif);color:var(--ink);text-decoration:none}
nav{display:flex;gap:14px;flex-wrap:wrap;font-size:14px}nav a{color:var(--ink-3);text-decoration:none}nav a[aria-current]{color:var(--ink);font-weight:600}
h1{font:600 34px/1.25 var(--serif);margin:24px 0 8px;letter-spacing:-.01em}
.meta{color:var(--ink-3);font-size:14px;margin:0 0 20px}
.draft{background:var(--warn-bg);color:var(--warn-fg);border-radius:10px;padding:10px 14px;font-size:14px;margin:0 0 20px}
.intro{color:var(--ink-2);margin:0 0 8px}
section{border-top:1px solid var(--border-soft);padding:20px 0 4px;margin-top:20px}
h2{font:600 20px/1.4 var(--serif);margin:0 0 10px}
ul{margin:0;padding-left:1.2em}li{margin:0 0 8px}p{margin:0 0 8px}
footer{display:flex;gap:16px;flex-wrap:wrap;color:var(--ink-3);font-size:14px;padding-top:32px;padding-bottom:48px;border-top:1px solid var(--border-soft);margin-top:40px}
@media (max-width:480px){h1{font-size:28px}body{font-size:15px}}
</style>
</head>
<body>
<header><a class="brand" href="${HOME[lang]}">Kumi</a><nav aria-label="Language">${langs}</nav></header>
<main>
<h1>${esc(doc.title)}</h1>
<p class="meta">${esc(L.effective)}：${esc(fill[lang].date)}</p>
${placeholder ? `<p class="draft" role="note">${esc(L.draft)}</p>` : ""}
<p class="intro">${esc(doc.intro)}</p>
${body}
</main>
<footer><a href="${HOME[lang]}">${esc(L.home)}</a><a href="${other}${L.file}.html">${esc(L[other])}</a><span>© 2026 Kumi</span></footer>
</body>
</html>
`;
}

for (const kind of ["privacy", "terms"]) for (const lang of ["zh", "en", "ja"]) writeFileSync(join(SITE, `${kind}${LABELS[lang].file}.html`), page(kind, lang));
console.log(`site/privacy*.html、site/terms*.html 已生成${placeholder ? "（含占位，发布前替换）" : ""}`);
