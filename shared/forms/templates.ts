/**
 * 内置模板（前后端共用）：列表页展示模板信息，后端 `POST /forms` 用它生成草稿。
 *
 * 每个模板都写全中、英、日三种语言。创建时选默认语言和要带上的语言，
 * 没选的语言译文会被剥掉（否则翻译进度会把它们算成「已翻译」）。
 * 选项值一律用英文 slug，与语言无关，分析与导出按它合并。
 */

import {
    createEnding, createNote, createQuestion, createStep, defaultTargets, isLocale, LOCALES, newId, normalizeForm,
    type ChoiceOption, type FormDef, type LText, type Locale, type Question, type QuestionType, type Step
} from './form.ts';

export type TemplateId =
    | 'csat' | 'nps' | 'product_feedback' | 'website_feedback'
    | 'checkout_exit' | 'lead_capture' | 'event_registration' | 'event_feedback';

export type TemplateCategory = 'satisfaction' | 'product' | 'ecommerce' | 'lead' | 'event';

export interface TemplateInfo {
    id: TemplateId;
    category: TemplateCategory;
    name: LText;
    description: LText;
    /** 预计填写分钟数。 */
    minutes: number;
    /** 推荐的分享方式（列表页提示用）。 */
    channel: 'link' | 'embed' | 'popup';
}

const L = (zh: string, en: string, ja: string): LText => ({ 'zh-CN': zh, 'en-US': en, 'ja-JP': ja });

export const TEMPLATE_LOCALES: Locale[] = ['zh-CN', 'en-US', 'ja-JP'];

export const TEMPLATE_CATEGORIES: Record<TemplateCategory, LText> = {
    satisfaction: L('满意度', 'Satisfaction', '満足度'),
    product: L('产品', 'Product', 'プロダクト'),
    ecommerce: L('电商', 'E-commerce', 'EC'),
    lead: L('获客', 'Lead generation', 'リード獲得'),
    event: L('活动', 'Events', 'イベント')
};

// ── 构造小工具 ─────────────────────────────────────────────────────────

function opts(...items: Array<[string, LText, Partial<ChoiceOption>?]>): ChoiceOption[] {
    return items.map(([value, label, extra]) => ({ id: newId('o'), value, label, ...(extra ?? {}) }));
}

function q<T extends QuestionType>(type: T, key: string, patch: Record<string, unknown>): Question {
    return Object.assign(createQuestion(type, key), patch) as Question;
}

function step(n: number, title: LText, description?: LText): Step {
    const s = createStep(n);
    s.title = title;
    if (description) s.description = description;
    return s;
}

function note(content: LText) {
    const n = createNote();
    n.content = content;
    return n;
}

function ending(title: LText, message: LText) {
    const e = createEnding();
    e.title = title;
    e.message = message;
    return e;
}

const OTHER = L('其他', 'Other', 'その他');
const CONSENT = L('我同意按照隐私政策处理我提交的信息', 'I agree to the processing of my information under the privacy policy', 'プライバシーポリシーに基づく情報の取り扱いに同意します');
// 函数而非常量：Workers 不允许在全局作用域生成随机数（newId），模块级常量会让 worker 启动失败。
const thanks = () => ending(L('感谢填写！', 'Thank you!', 'ご回答ありがとうございました！'), L('你的回答已提交。', 'Your response has been recorded.', '回答を送信しました。'));

function base(title: LText, description: LText | undefined, steps: Step[], extra: Partial<FormDef> = {}): FormDef {
    return {
        schema: 1, title, description, defaultLocale: 'zh-CN', locales: ['zh-CN'],
        steps, endings: [thanks()], theme: undefined as never, settings: undefined as never, events: [],
        ...extra
    };
}

// ── 模板 ─────────────────────────────────────────────────────────────

function csat(): FormDef {
    const s1 = step(1, L('关于你', 'About you', 'あなたについて'));
    const s2 = step(2, L('产品体验', 'Product experience', '製品の使用感'),
        L('这一部分了解你最近 30 天使用产品的感受，大约需要 1 分钟。', 'This part asks how the product has worked for you over the last 30 days. It takes about a minute.', '直近 30 日間の使用感についてお聞きします。所要時間は約 1 分です。'));
    const s3 = step(3, L('打分原因', 'Why this score', 'スコアの理由'));
    const s4 = step(4, L('建议', 'Suggestions', 'ご意見'));

    s1.items.push(
        q('single', 'role', {
            title: L('您在团队中的角色是？', 'What is your role on the team?', 'チームでの役割は何ですか？'), required: true,
            options: opts(
                ['marketing', L('市场 / 增长', 'Marketing / Growth', 'マーケティング / グロース')],
                ['product', L('产品经理', 'Product manager', 'プロダクトマネージャー')],
                ['analyst', L('数据分析', 'Data analyst', 'データアナリスト')],
                ['operations', L('运营', 'Operations', '運用')],
                ['other', OTHER, { isOther: true, allowOther: true }])
        }),
        q('dropdown', 'company_size', {
            title: L('贵公司的规模', 'Company size', '会社の規模'),
            options: opts(
                ['1_10', L('1–10 人', '1–10', '1〜10 人')],
                ['11_50', L('11–50 人', '11–50', '11〜50 人')],
                ['51_200', L('51–200 人', '51–200', '51〜200 人')],
                ['201_1000', L('201–1000 人', '201–1,000', '201〜1,000 人')],
                ['1000_plus', L('1000 人以上', 'Over 1,000', '1,000 人以上')])
        })
    );
    const nps = q('nps', 'nps_score', {
        title: L('您向同事推荐我们的可能性有多大？', 'How likely are you to recommend us to a colleague?', '同僚に勧める可能性はどのくらいありますか？'), required: true
    });
    s2.items.push(
        q('multiple', 'features', {
            title: L('您最常用哪些功能？', 'Which features do you use most?', 'よく使う機能はどれですか？'),
            description: L('可多选，最多 3 项', 'Choose up to 3', '3 つまで選べます'), required: true, minSelect: 1, maxSelect: 3,
            options: opts(
                ['heatmap', L('热力图', 'Heatmaps', 'ヒートマップ')],
                ['funnel', L('转化漏斗', 'Funnels', 'ファネル分析')],
                ['ab_test', L('A/B 测试', 'A/B testing', 'A/B テスト')],
                ['popup', L('弹窗与站内体验', 'Pop-ups & on-site experiences', 'ポップアップ・サイト内体験')],
                ['segment', L('用户分群', 'Segments', 'セグメント')])
        }),
        nps,
        q('matrix', 'ratings', {
            rows: [
                { id: newId('r'), value: 'accuracy', label: L('数据准确性', 'Data accuracy', 'データの正確さ') },
                { id: newId('r'), value: 'ease', label: L('易用性', 'Ease of use', '使いやすさ') },
                { id: newId('r'), value: 'speed', label: L('加载速度', 'Loading speed', '読み込み速度') },
                { id: newId('r'), value: 'support', label: L('客服响应', 'Support response', 'サポート対応') }]
        })
    );
    // 打 7 分及以上的跳过「打分原因」。
    s2.logic.push({ id: newId('l'), match: 'all', conditions: [{ questionId: nps.id, op: 'between', value: [7, 10] }], goTo: s4.id });
    s3.items.push(q('textarea', 'nps_reason', {
        title: L('是什么让您打了这个分数？', 'What is the main reason for your score?', 'このスコアをつけた主な理由は何ですか？'), required: true
    }));
    s4.items.push(
        note(L('最后两个问题，谢谢你的耐心。', 'Two last questions. Thanks for your patience.', '最後に 2 つだけ質問します。')),
        q('textarea', 'suggestion', { title: L('还有什么建议？', 'Any other suggestions?', 'ほかにご意見はありますか？') }),
        q('email', 'email', {
            title: L('联系邮箱', 'Contact email', '連絡先メールアドレス'),
            description: L('如果愿意我们就你的建议联系你，请留下邮箱。', 'Leave your email if we may follow up on your feedback.', 'ご意見についてご連絡してもよければご記入ください。')
        })
    );
    return base(L('客户满意度调研', 'Customer satisfaction survey', '顧客満足度アンケート'),
        L('大约 3 分钟。你的回答会帮助我们改进产品。', 'About 3 minutes. Your answers help us improve.', '所要時間は約 3 分です。今後の改善に役立てます。'),
        [s1, s2, s3, s4], {
            events: [
                { id: newId('ev'), trigger: 'submit', name: 'survey:submit', targets: { ...defaultTargets(), dataLayer: true } },
                { id: newId('ev'), trigger: 'answer_match', name: 'survey:detractor', condition: { questionId: nps.id, op: 'between', value: [0, 6] }, targets: defaultTargets() }
            ]
        });
}

function npsQuick(): FormDef {
    const s1 = step(1, L('推荐意愿', 'Recommendation', 'おすすめ度'));
    const s2 = step(2, L('哪里可以更好', 'What could be better', '改善してほしい点'));
    const s3 = step(3, L('你喜欢什么', 'What you like', '気に入っている点'));
    const s4 = step(4, L('保持联系', 'Stay in touch', 'ご連絡先'));
    const nps = q('nps', 'nps_score', {
        title: L('您向朋友或同事推荐我们的可能性有多大？', 'How likely are you to recommend us to a friend or colleague?', '友人や同僚に勧める可能性はどのくらいありますか？'), required: true
    });
    s1.items.push(nps);
    s1.logic.push({ id: newId('l'), match: 'all', conditions: [{ questionId: nps.id, op: 'between', value: [9, 10] }], goTo: s3.id });
    s2.items.push(q('textarea', 'improve', {
        title: L('我们最应该改进的一件事是什么？', 'What is the one thing we should improve most?', '最も改善すべき点を 1 つ教えてください。'), required: true
    }));
    s2.logic.push({ id: newId('l'), match: 'any', conditions: [{ questionId: nps.id, op: 'answered' }], goTo: s4.id });
    s3.items.push(q('textarea', 'like_most', {
        title: L('你最喜欢我们的哪一点？', 'What do you like most about us?', '最も気に入っている点は何ですか？'), required: true
    }));
    s4.items.push(
        q('single', 'follow_up', {
            title: L('我们可以就你的反馈联系你吗？', 'May we contact you about your feedback?', 'このご意見についてご連絡してもよろしいですか？'),
            options: opts(['yes', L('可以', 'Yes', 'はい')], ['no', L('不用了', 'No, thanks', 'いいえ')])
        }),
        q('email', 'email', { title: L('联系邮箱', 'Email', 'メールアドレス') })
    );
    return base(L('NPS 快速调研', 'Quick NPS survey', 'NPS クイックアンケート'),
        L('一分钟就好。', 'It takes a minute.', '1 分で終わります。'), [s1, s2, s3, s4], {
            events: [{ id: newId('ev'), trigger: 'answer_match', name: 'survey:detractor', condition: { questionId: nps.id, op: 'between', value: [0, 6] }, targets: { ...defaultTargets(), dataLayer: true } }]
        });
}

function productFeedback(): FormDef {
    const s1 = step(1, L('使用情况', 'How you use it', 'ご利用状況'));
    const s2 = step(2, L('评价', 'Your rating', '評価'));
    const s3 = step(3, L('想法与内测', 'Ideas and beta', 'ご要望とベータ版'));
    s1.items.push(
        q('single', 'frequency', {
            title: L('你多久使用一次这个功能？', 'How often do you use this feature?', 'この機能をどのくらいの頻度で使いますか？'), required: true,
            options: opts(
                ['daily', L('每天', 'Every day', '毎日')],
                ['weekly', L('每周几次', 'A few times a week', '週に数回')],
                ['monthly', L('每月几次', 'A few times a month', '月に数回')],
                ['rarely', L('很少', 'Rarely', 'ほとんど使わない')])
        }),
        q('multiple', 'use_cases', {
            title: L('你主要用它做什么？', 'What do you mainly use it for?', '主な用途は何ですか？'),
            options: opts(
                ['reporting', L('做报表', 'Reporting', 'レポート作成')],
                ['analysis', L('分析问题', 'Investigating issues', '課題の分析')],
                ['sharing', L('和团队分享', 'Sharing with the team', 'チームへの共有')],
                ['monitoring', L('日常监控', 'Day-to-day monitoring', '日々のモニタリング')],
                ['other', OTHER, { isOther: true, allowOther: true }])
        })
    );
    s2.items.push(
        q('rating', 'satisfaction', { title: L('整体满意度', 'Overall satisfaction', '総合満足度'), required: true, max: 5 }),
        q('scale', 'ease', {
            title: L('上手难度', 'How easy was it to get started?', '使い始めやすさ'), min: 1, max: 7,
            lowLabel: L('非常难', 'Very difficult', 'とても難しい'), highLabel: L('非常容易', 'Very easy', 'とても簡単')
        }),
        q('single', 'disappointed', {
            title: L('如果不能再用这个功能，你会有多失望？', 'How would you feel if you could no longer use this feature?', 'この機能が使えなくなったらどう感じますか？'),
            options: opts(
                ['very', L('非常失望', 'Very disappointed', 'とても残念')],
                ['somewhat', L('有点失望', 'Somewhat disappointed', 'やや残念')],
                ['not', L('无所谓', 'Not disappointed', '特に困らない')])
        })
    );
    const beta = q('single', 'beta', {
        title: L('愿意参加新功能内测吗？', 'Would you like to join the beta for new features?', '新機能のベータ版に参加しますか？'),
        options: opts(['yes', L('愿意', 'Yes', 'はい')], ['no', L('暂不', 'Not now', '今は参加しない')])
    });
    s3.items.push(
        q('textarea', 'missing', { title: L('你最希望增加什么？', 'What would you most like us to add?', '最も追加してほしい機能は何ですか？') }),
        beta,
        q('email', 'email', { title: L('内测联系邮箱', 'Email for the beta', 'ベータ版のご連絡先メールアドレス') })
    );
    return base(L('产品功能反馈', 'Product feedback', '製品フィードバック'),
        L('帮我们决定接下来做什么。', 'Help us decide what to build next.', '次に開発する機能の参考にします。'), [s1, s2, s3]);
}

function websiteFeedback(): FormDef {
    const s1 = step(1, L('这次访问', 'This visit', '今回のご訪問'));
    const s2 = step(2, L('没找到什么', 'What was missing', '見つからなかったもの'));
    const s3 = step(3, L('体验', 'Experience', '使い心地'));
    const found = q('single', 'found', {
        title: L('你找到想要的内容了吗？', 'Did you find what you were looking for?', 'お探しの情報は見つかりましたか？'), required: true,
        options: opts(['yes', L('找到了', 'Yes', 'はい')], ['partly', L('部分找到', 'Partly', '一部見つかった')], ['no', L('没找到', 'No', 'いいえ')])
    });
    s1.items.push(
        q('single', 'purpose', {
            title: L('你今天来网站是为了？', 'What brought you to the site today?', '本日のご訪問の目的は何ですか？'), required: true,
            options: opts(
                ['research', L('了解产品', 'Learning about products', '製品について調べる')],
                ['buy', L('购买', 'Buying', '購入する')],
                ['support', L('寻求帮助', 'Getting help', 'サポートを受ける')],
                ['pricing', L('看价格', 'Checking prices', '価格を確認する')],
                ['other', OTHER, { isOther: true, allowOther: true }])
        }),
        found
    );
    s1.logic.push({ id: newId('l'), match: 'all', conditions: [{ questionId: found.id, op: 'eq', value: 'yes' }], goTo: s3.id });
    s2.items.push(q('textarea', 'looking_for', { title: L('你在找什么？', 'What were you looking for?', '何をお探しでしたか？'), required: true }));
    s3.items.push(
        q('scale', 'ease', {
            title: L('这个网站好用吗？', 'How easy is the site to use?', 'このサイトは使いやすいですか？'), required: true, min: 1, max: 5,
            lowLabel: L('很难用', 'Very hard', 'とても使いにくい'), highLabel: L('很好用', 'Very easy', 'とても使いやすい')
        }),
        q('textarea', 'improve', { title: L('有什么可以改进的？', 'What could we improve?', '改善してほしい点はありますか？') })
    );
    return base(L('网站体验反馈', 'Website feedback', 'Web サイトのご意見'), undefined, [s1, s2, s3]);
}

function checkoutExit(): FormDef {
    const s1 = step(1, L('还没下单？', 'Not ready to order?', 'ご注文はまだですか？'),
        L('告诉我们原因，只要 10 秒。', 'Tell us why. It takes 10 seconds.', '理由を教えてください（10 秒で終わります）。'));
    const reason = q('single', 'reason', {
        title: L('是什么让你暂时不下单？', 'What is stopping you from ordering?', 'ご注文をためらっている理由は何ですか？'), required: true,
        options: opts(
            ['shipping_cost', L('运费太高', 'Shipping costs too much', '送料が高い')],
            ['price', L('还在比价', 'Comparing prices', '価格を比較している')],
            ['just_browsing', L('只是看看', 'Just browsing', '見ているだけ')],
            ['payment', L('没有想用的付款方式', 'My payment method is not available', '希望の支払い方法がない')],
            ['delivery_time', L('配送太慢', 'Delivery takes too long', '配送に時間がかかる')],
            ['complicated', L('结账步骤太复杂', 'Checkout is too complicated', '購入手続きが面倒')],
            ['other', OTHER, { isOther: true, allowOther: true }])
    });
    s1.items.push(reason, q('single', 'coupon', {
        title: L('如果有优惠券，你会现在下单吗？', 'Would a coupon make you order now?', 'クーポンがあれば今注文しますか？'),
        options: opts(['yes', L('会', 'Yes', 'はい')], ['maybe', L('可能会', 'Maybe', 'たぶん')], ['no', L('不会', 'No', 'いいえ')])
    }));
    const def = base(L('结账放弃原因', 'Checkout exit survey', 'カゴ落ち理由アンケート'), undefined, [s1]);
    def.endings = [ending(L('谢谢你的反馈！', 'Thanks for your feedback!', 'ご協力ありがとうございました！'),
        L('我们会认真改进。', 'We will use it to improve.', '今後の改善に役立てます。'))];
    def.events = [
        { id: newId('ev'), trigger: 'answer_match', name: 'survey:coupon_interest', condition: { questionId: s1.items[1]!.id, op: 'neq', value: 'no' }, targets: { ...defaultTargets(), dataLayer: true, ptengine: true } },
        { id: newId('ev'), trigger: 'submit', name: 'survey:checkout_reason', targets: { ...defaultTargets(), ptengine: true } }
    ];
    return def;
}

function leadCapture(): FormDef {
    const s1 = step(1, L('你的需求', 'What you need', 'ご要望'));
    const s2 = step(2, L('联系方式', 'Contact details', 'ご連絡先'));
    s1.items.push(
        q('multiple', 'interest', {
            title: L('你对哪些方面感兴趣？', 'What are you interested in?', 'ご興味のある内容を選んでください'), required: true,
            options: opts(
                ['demo', L('产品演示', 'A product demo', '製品デモ')],
                ['pricing', L('价格方案', 'Pricing', '料金プラン')],
                ['trial', L('免费试用', 'A free trial', '無料トライアル')],
                ['partnership', L('合作', 'Partnership', '提携')],
                ['other', OTHER, { isOther: true, allowOther: true }])
        }),
        q('dropdown', 'company_size', {
            title: L('公司规模', 'Company size', '会社の規模'), required: true,
            options: opts(
                ['1_10', L('1–10 人', '1–10', '1〜10 人')],
                ['11_50', L('11–50 人', '11–50', '11〜50 人')],
                ['51_200', L('51–200 人', '51–200', '51〜200 人')],
                ['201_1000', L('201–1000 人', '201–1,000', '201〜1,000 人')],
                ['1000_plus', L('1000 人以上', 'Over 1,000', '1,000 人以上')])
        }),
        q('textarea', 'message', { title: L('想先告诉我们的情况', 'Anything you want to tell us first', '事前にお伝えいただきたいこと') })
    );
    s2.items.push(
        q('text', 'name', { title: L('姓名', 'Name', 'お名前'), required: true }),
        q('text', 'company', { title: L('公司', 'Company', '会社名'), required: true }),
        q('email', 'email', { title: L('工作邮箱', 'Work email', '勤務先メールアドレス'), required: true }),
        q('phone', 'phone', { title: L('电话', 'Phone', '電話番号') }),
        q('consent', 'consent', { title: CONSENT, required: true })
    );
    const def = base(L('咨询与获客表单', 'Contact sales', 'お問い合わせフォーム'),
        L('留下信息，我们会在 1 个工作日内联系你。', 'Leave your details and we will get back to you within one business day.', '1 営業日以内に担当者からご連絡します。'), [s1, s2]);
    def.endings = [ending(L('已收到！', 'Got it!', '受け付けました！'),
        L('我们会尽快联系你。', 'We will be in touch soon.', '担当者よりご連絡いたします。'))];
    def.settings = { submitMode: 'step' } as never;
    def.events = [{ id: newId('ev'), trigger: 'submit', name: 'survey:lead', targets: { ...defaultTargets(), dataLayer: true, ptengine: true } }];
    return def;
}

function eventRegistration(): FormDef {
    const s1 = step(1, L('报名信息', 'Your details', '参加者情報'));
    const s2 = step(2, L('参会安排', 'Attendance', '参加方法'));
    s1.items.push(
        q('text', 'name', { title: L('姓名', 'Name', 'お名前'), required: true }),
        q('email', 'email', { title: L('邮箱', 'Email', 'メールアドレス'), required: true }),
        q('text', 'company', { title: L('公司', 'Company', '会社名') }),
        q('dropdown', 'role', {
            title: L('职位', 'Job role', '職種'),
            options: opts(
                ['marketing', L('市场', 'Marketing', 'マーケティング')],
                ['sales', L('销售', 'Sales', '営業')],
                ['product', L('产品', 'Product', 'プロダクト')],
                ['engineering', L('技术', 'Engineering', 'エンジニアリング')],
                ['executive', L('管理层', 'Executive', '経営層')],
                ['other', OTHER])
        })
    );
    s2.items.push(
        q('single', 'format', {
            title: L('参加方式', 'How will you attend?', '参加方法'), required: true,
            options: opts(['onsite', L('线下参加', 'In person', '会場で参加')], ['online', L('线上直播', 'Online', 'オンラインで参加')])
        }),
        q('multiple', 'sessions', {
            title: L('想参加的分会场', 'Sessions you want to join', '参加したいセッション'),
            options: opts(
                ['keynote', L('主题演讲', 'Keynote', '基調講演')],
                ['workshop', L('实操工作坊', 'Hands-on workshop', 'ハンズオン')],
                ['case', L('客户案例', 'Customer stories', '導入事例')],
                ['networking', L('交流会', 'Networking', '交流会')])
        }),
        q('textarea', 'questions', { title: L('想提前提的问题', 'Questions for the speakers', '登壇者への事前質問') }),
        q('consent', 'consent', { title: CONSENT, required: true })
    );
    const def = base(L('活动报名', 'Event registration', 'イベント申し込み'), undefined, [s1, s2]);
    def.endings = [ending(L('报名成功！', 'You are registered!', 'お申し込みが完了しました！'),
        L('确认邮件和参会信息会发到你的邮箱。', 'We will email you a confirmation and joining details.', '確認メールと参加方法をお送りします。'))];
    return def;
}

function eventFeedback(): FormDef {
    const s1 = step(1, L('整体评价', 'Overall', '全体の評価'));
    const s2 = step(2, L('下次活动', 'Next time', '次回について'));
    s1.items.push(
        q('rating', 'overall', { title: L('你对这次活动的整体评价', 'How would you rate the event overall?', '今回のイベントの総合評価'), required: true, max: 5 }),
        q('matrix', 'aspects', {
            title: L('请评价以下方面', 'Please rate the following', '以下の項目を評価してください'),
            rows: [
                { id: newId('r'), value: 'content', label: L('内容', 'Content', '内容') },
                { id: newId('r'), value: 'speakers', label: L('讲者', 'Speakers', '登壇者') },
                { id: newId('r'), value: 'venue', label: L('场地 / 直播', 'Venue / stream', '会場 / 配信') },
                { id: newId('r'), value: 'organization', label: L('组织安排', 'Organization', '運営') }]
        }),
        q('nps', 'nps_score', { title: L('你向同事推荐我们活动的可能性有多大？', 'How likely are you to recommend our events to a colleague?', '同僚に当イベントを勧める可能性はどのくらいありますか？') })
    );
    s2.items.push(
        q('multiple', 'topics', {
            title: L('下次想听哪些主题？', 'Which topics should we cover next time?', '次回聞きたいテーマ'),
            options: opts(
                ['ai', L('AI 应用', 'AI in practice', 'AI 活用')],
                ['cro', L('转化率优化', 'Conversion optimization', 'CVR 改善')],
                ['data', L('数据分析', 'Data analysis', 'データ分析')],
                ['cases', L('行业案例', 'Industry case studies', '業界事例')],
                ['other', OTHER, { isOther: true, allowOther: true }])
        }),
        q('textarea', 'comment', { title: L('还有什么想说的？', 'Anything else?', 'そのほかご意見があればご記入ください') })
    );
    return base(L('活动反馈', 'Event feedback', 'イベントアンケート'),
        L('感谢参加！花一分钟告诉我们你的感受。', 'Thanks for coming! Tell us how it went in a minute.', 'ご参加ありがとうございました。1 分ほどでご回答いただけます。'), [s1, s2]);
}

const BUILDERS: Record<TemplateId, () => FormDef> = {
    csat, nps: npsQuick, product_feedback: productFeedback, website_feedback: websiteFeedback,
    checkout_exit: checkoutExit, lead_capture: leadCapture, event_registration: eventRegistration, event_feedback: eventFeedback
};

export const TEMPLATES: TemplateInfo[] = [
    { id: 'csat', category: 'satisfaction', minutes: 3, channel: 'link',
        name: L('客户满意度调研', 'Customer satisfaction survey', '顧客満足度アンケート'),
        description: L('角色、常用功能、NPS 与各方面评分，打低分的追问原因。', 'Role, favorite features, NPS and ratings, with a follow-up for low scores.', '役割・よく使う機能・NPS・項目別評価。低評価には理由を質問します。') },
    { id: 'nps', category: 'satisfaction', minutes: 1, channel: 'popup',
        name: L('NPS 快速调研', 'Quick NPS survey', 'NPS クイックアンケート'),
        description: L('一道 NPS，推荐者和贬损者分别追问一个问题。', 'One NPS question, with a different follow-up for promoters and detractors.', 'NPS を 1 問。推奨者と批判者で異なる追加質問をします。') },
    { id: 'product_feedback', category: 'product', minutes: 2, channel: 'embed',
        name: L('产品功能反馈', 'Product feedback', '製品フィードバック'),
        description: L('使用频率、满意度、上手难度，顺便招募内测用户。', 'Usage, satisfaction and ease of use, plus beta sign-ups.', '利用頻度・満足度・使いやすさを聞き、ベータ版参加者も募集します。') },
    { id: 'website_feedback', category: 'product', minutes: 1, channel: 'popup',
        name: L('网站体验反馈', 'Website feedback', 'Web サイトのご意見'),
        description: L('来访目的、是否找到内容，没找到的追问在找什么。', 'Why visitors came and whether they found it, asking what was missing if not.', '訪問目的と目的の情報が見つかったか。見つからなければ内容を質問します。') },
    { id: 'checkout_exit', category: 'ecommerce', minutes: 1, channel: 'popup',
        name: L('结账放弃原因', 'Checkout exit survey', 'カゴ落ち理由アンケート'),
        description: L('适合离开意图弹窗：为什么不下单、优惠券能否挽回。', 'For exit-intent pop-ups: why shoppers leave and whether a coupon would help.', '離脱時ポップアップ向け。購入しない理由とクーポンの効果を聞きます。') },
    { id: 'lead_capture', category: 'lead', minutes: 2, channel: 'embed',
        name: L('咨询与获客表单', 'Contact sales', 'お問い合わせフォーム'),
        description: L('需求、公司规模和联系方式，分步提交不丢线索。', 'Needs, company size and contact details, saved step by step so no lead is lost.', 'ご要望・会社規模・連絡先。ステップごとに送信して取りこぼしを防ぎます。') },
    { id: 'event_registration', category: 'event', minutes: 2, channel: 'link',
        name: L('活动报名', 'Event registration', 'イベント申し込み'),
        description: L('参会人信息、线上或线下、想参加的分会场。', 'Attendee details, in person or online, and preferred sessions.', '参加者情報・参加方法・参加したいセッション。') },
    { id: 'event_feedback', category: 'event', minutes: 1, channel: 'link',
        name: L('活动反馈', 'Event feedback', 'イベントアンケート'),
        description: L('整体评分、各方面评价、NPS 和下次想听的主题。', 'Overall rating, aspect ratings, NPS and topics for next time.', '総合評価・項目別評価・NPS・次回聞きたいテーマ。') }
];

export function isTemplateId(v: unknown): v is TemplateId {
    return typeof v === 'string' && v in BUILDERS;
}

/** 题目数（列表页展示用）。 */
export function templateQuestionCount(id: TemplateId): number {
    return BUILDERS[id]().steps.reduce((n, s) => n + s.items.filter(i => i.kind === 'question').length, 0);
}

function isLText(v: unknown): v is LText {
    if (!v || typeof v !== 'object' || Array.isArray(v)) return false;
    const keys = Object.keys(v);
    return keys.length > 0 && keys.every(k => (LOCALES as readonly string[]).includes(k) && typeof (v as Record<string, unknown>)[k] === 'string');
}

/** 把所有 LText 里不在 keep 中的语言删掉。 */
function pruneLocales(node: unknown, keep: Set<string>): void {
    if (Array.isArray(node)) { node.forEach(n => pruneLocales(n, keep)); return; }
    if (!node || typeof node !== 'object') return;
    for (const v of Object.values(node)) {
        if (isLText(v)) {
            for (const l of Object.keys(v)) if (!keep.has(l)) delete (v as Record<string, string>)[l];
        } else {
            pruneLocales(v, keep);
        }
    }
}

/**
 * 生成模板草稿。
 * @param defaultLocale 默认语言（编辑与回退用）
 * @param locales 要带上的语言（会自动包含默认语言）；模板只写了中英日，其他语言创建后自己翻译。
 */
export function buildTemplate(id: TemplateId, defaultLocale: Locale, locales: Locale[] = [defaultLocale]): FormDef {
    const raw = BUILDERS[id]();
    const wanted = [defaultLocale, ...locales.filter(l => isLocale(l) && l !== defaultLocale)];
    const def = normalizeForm({
        ...raw,
        defaultLocale,
        locales: wanted,
        settings: { ...(raw.settings ?? {}) } as never
    });
    // 模板没写的语言（如韩语作默认语言）：先用英文顶上，编辑器里会显示为已有内容，用户再改。
    if (!TEMPLATE_LOCALES.includes(defaultLocale)) {
        const fill = (node: unknown): void => {
            if (Array.isArray(node)) { node.forEach(fill); return; }
            if (!node || typeof node !== 'object') return;
            for (const v of Object.values(node)) {
                if (isLText(v)) { if (!v[defaultLocale] && v['en-US']) v[defaultLocale] = v['en-US']; }
                else fill(v);
            }
        };
        fill(def);
    }
    pruneLocales(def, new Set(wanted));
    return def;
}
