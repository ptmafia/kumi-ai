/**
 * 填写端的系统文案（按钮、校验提示、状态页）。表单内容本身的译文在 FormDef 的 LText 里。
 * 带变量用 `{name}` 占位。
 */

import type { AnswerError, Locale } from '../../../../shared/forms/form.ts';

type Dict = Record<SysKey, string>;

export type SysKey =
    | 'next' | 'back' | 'submit' | 'submitting' | 'retry' | 'close' | 'language'
    | 'stepOf' | 'selectPlaceholder' | 'otherPlaceholder' | 'requiredMark' | 'start' | 'copy' | 'copied' | 'chooseUpTo' | 'chooseAtLeast' | 'chooseRange'
    | 'submitFailed' | 'submitFailedHint' | 'redirecting' | 'branding'
    | 'pausedTitle' | 'pausedMessage' | 'endedTitle' | 'endedMessage' | 'limitTitle' | 'limitMessage'
    | 'doneTitle' | 'doneMessage' | 'fixErrors'
    | AnswerError;

const zh: Dict = {
    next: '下一步', back: '上一步', submit: '提交', submitting: '提交中…', retry: '重试', close: '关闭', language: '语言',
    stepOf: '第 {x} 步，共 {y} 步', selectPlaceholder: '请选择', otherPlaceholder: '请填写', requiredMark: '（必填）', start: '开始填写', copy: '复制', copied: '已复制',
    chooseUpTo: '最多选 {max} 项', chooseAtLeast: '至少选 {min} 项', chooseRange: '选 {min}–{max} 项',
    submitFailed: '提交没有成功', submitFailedHint: '请检查网络后重试，已填写的内容不会丢失。',
    redirecting: '{n} 秒后跳转…', branding: '由 Kumi 提供',
    pausedTitle: '问卷已暂停', pausedMessage: '这份问卷暂时不接受新的回答，请稍后再来。',
    endedTitle: '问卷已结束', endedMessage: '这份问卷已经截止，感谢关注。',
    limitTitle: '问卷已结束', limitMessage: '这份问卷已收满答卷，感谢关注。',
    doneTitle: '你已经填写过了', doneMessage: '每人只能提交一次，感谢你的参与。',
    fixErrors: '有题目还没填好，请检查标红的地方。',
    required: '这道题必须回答', invalid_email: '请输入有效的邮箱地址', invalid_phone: '请输入有效的电话号码',
    invalid_number: '请输入数字', invalid_date: '请选择有效的日期', too_few: '请至少选择 {min} 项',
    too_many: '最多只能选择 {max} 项', too_short: '至少需要 {min} 个字', too_long: '不能超过 {max} 个字',
    out_of_range: '请输入 {min} 到 {max} 之间的值', invalid_option: '这个选项无效，请重新选择', other_required: '请填写「{opt}」的补充内容'
};

const en: Dict = {
    next: 'Next', back: 'Back', submit: 'Submit', submitting: 'Submitting…', retry: 'Try again', close: 'Close', language: 'Language',
    stepOf: 'Step {x} of {y}', selectPlaceholder: 'Select an option', otherPlaceholder: 'Please specify', requiredMark: ' (required)', start: 'Start', copy: 'Copy', copied: 'Copied',
    chooseUpTo: 'Choose up to {max}', chooseAtLeast: 'Choose at least {min}', chooseRange: 'Choose {min}–{max}',
    submitFailed: 'Your response wasn’t sent', submitFailedHint: 'Check your connection and try again. Your answers are kept.',
    redirecting: 'Redirecting in {n}s…', branding: 'Powered by Kumi',
    pausedTitle: 'This survey is paused', pausedMessage: 'It isn’t accepting responses right now. Please check back later.',
    endedTitle: 'This survey has closed', endedMessage: 'The deadline has passed. Thanks for your interest.',
    limitTitle: 'This survey has closed', limitMessage: 'It has reached its response limit. Thanks for your interest.',
    doneTitle: 'You’ve already responded', doneMessage: 'Only one response is allowed per person. Thanks for taking part.',
    fixErrors: 'Some answers need attention. Check the highlighted questions.',
    required: 'This question is required', invalid_email: 'Enter a valid email address', invalid_phone: 'Enter a valid phone number',
    invalid_number: 'Enter a number', invalid_date: 'Choose a valid date', too_few: 'Choose at least {min}',
    too_many: 'Choose no more than {max}', too_short: 'Enter at least {min} characters', too_long: 'Keep it under {max} characters',
    out_of_range: 'Enter a value from {min} to {max}', invalid_option: 'That option isn’t valid. Choose again.', other_required: 'Please add details for “{opt}”'
};

const ja: Dict = {
    next: '次へ', back: '戻る', submit: '送信', submitting: '送信中…', retry: '再試行', close: '閉じる', language: '言語',
    stepOf: 'ステップ {x} / {y}', selectPlaceholder: '選択してください', otherPlaceholder: '具体的にご記入ください', requiredMark: '（必須）', start: '回答をはじめる', copy: 'コピー', copied: 'コピーしました',
    chooseUpTo: '{max} つまで選べます', chooseAtLeast: '{min} つ以上選んでください', chooseRange: '{min}〜{max} つ選んでください',
    submitFailed: '送信できませんでした', submitFailedHint: '通信環境をご確認のうえ、もう一度お試しください。入力内容は保持されています。',
    redirecting: '{n} 秒後に移動します…', branding: 'Powered by Kumi',
    pausedTitle: 'アンケートは一時停止中です', pausedMessage: '現在、回答を受け付けていません。時間をおいて再度お越しください。',
    endedTitle: 'アンケートは終了しました', endedMessage: '回答期限を過ぎました。ご関心をお寄せいただきありがとうございます。',
    limitTitle: 'アンケートは終了しました', limitMessage: '回答数が上限に達しました。ご関心をお寄せいただきありがとうございます。',
    doneTitle: 'すでに回答済みです', doneMessage: '回答はお一人様 1 回までです。ご協力ありがとうございました。',
    fixErrors: '未回答または入力に誤りのある設問があります。赤く表示された箇所をご確認ください。',
    required: 'この設問は必須です', invalid_email: '有効なメールアドレスを入力してください', invalid_phone: '有効な電話番号を入力してください',
    invalid_number: '数値を入力してください', invalid_date: '有効な日付を選んでください', too_few: '{min} つ以上選んでください',
    too_many: '選べるのは {max} つまでです', too_short: '{min} 文字以上で入力してください', too_long: '{max} 文字以内で入力してください',
    out_of_range: '{min}〜{max} の範囲で入力してください', invalid_option: 'この選択肢は無効です。選び直してください', other_required: '「{opt}」の詳細をご記入ください'
};

const ko: Dict = {
    next: '다음', back: '이전', submit: '제출', submitting: '제출 중…', retry: '다시 시도', close: '닫기', language: '언어',
    stepOf: '{y}단계 중 {x}단계', selectPlaceholder: '선택하세요', otherPlaceholder: '직접 입력해 주세요', requiredMark: ' (필수)', start: '시작하기', copy: '복사', copied: '복사됨',
    chooseUpTo: '최대 {max}개 선택', chooseAtLeast: '최소 {min}개 선택', chooseRange: '{min}~{max}개 선택',
    submitFailed: '제출하지 못했습니다', submitFailedHint: '네트워크 연결을 확인한 뒤 다시 시도해 주세요. 입력한 내용은 그대로 남아 있습니다.',
    redirecting: '{n}초 후 이동합니다…', branding: 'Powered by Kumi',
    pausedTitle: '설문이 일시 중지되었습니다', pausedMessage: '지금은 응답을 받지 않습니다. 잠시 후 다시 방문해 주세요.',
    endedTitle: '설문이 종료되었습니다', endedMessage: '응답 기한이 지났습니다. 관심을 가져 주셔서 감사합니다.',
    limitTitle: '설문이 종료되었습니다', limitMessage: '응답 수가 한도에 도달했습니다. 관심을 가져 주셔서 감사합니다.',
    doneTitle: '이미 응답하셨습니다', doneMessage: '1인당 한 번만 응답할 수 있습니다. 참여해 주셔서 감사합니다.',
    fixErrors: '확인이 필요한 답변이 있습니다. 빨간색으로 표시된 문항을 확인해 주세요.',
    required: '필수 문항입니다', invalid_email: '올바른 이메일 주소를 입력해 주세요', invalid_phone: '올바른 전화번호를 입력해 주세요',
    invalid_number: '숫자를 입력해 주세요', invalid_date: '올바른 날짜를 선택해 주세요', too_few: '최소 {min}개를 선택해 주세요',
    too_many: '최대 {max}개까지 선택할 수 있습니다', too_short: '{min}자 이상 입력해 주세요', too_long: '{max}자 이내로 입력해 주세요',
    out_of_range: '{min}~{max} 사이의 값을 입력해 주세요', invalid_option: '유효하지 않은 선택지입니다. 다시 선택해 주세요', other_required: '‘{opt}’에 대한 내용을 입력해 주세요'
};

const de: Dict = {
    next: 'Weiter', back: 'Zurück', submit: 'Absenden', submitting: 'Wird gesendet…', retry: 'Erneut versuchen', close: 'Schließen', language: 'Sprache',
    stepOf: 'Schritt {x} von {y}', selectPlaceholder: 'Bitte auswählen', otherPlaceholder: 'Bitte angeben', requiredMark: ' (Pflichtfeld)', start: 'Starten', copy: 'Kopieren', copied: 'Kopiert',
    chooseUpTo: 'Bis zu {max} auswählen', chooseAtLeast: 'Mindestens {min} auswählen', chooseRange: '{min}–{max} auswählen',
    submitFailed: 'Ihre Antwort wurde nicht gesendet', submitFailedHint: 'Prüfen Sie Ihre Verbindung und versuchen Sie es erneut. Ihre Angaben bleiben erhalten.',
    redirecting: 'Weiterleitung in {n} s…', branding: 'Bereitgestellt von Kumi',
    pausedTitle: 'Diese Umfrage ist pausiert', pausedMessage: 'Derzeit werden keine Antworten angenommen. Bitte schauen Sie später wieder vorbei.',
    endedTitle: 'Diese Umfrage ist beendet', endedMessage: 'Die Frist ist abgelaufen. Danke für Ihr Interesse.',
    limitTitle: 'Diese Umfrage ist beendet', limitMessage: 'Die maximale Anzahl an Antworten ist erreicht. Danke für Ihr Interesse.',
    doneTitle: 'Sie haben bereits teilgenommen', doneMessage: 'Pro Person ist nur eine Antwort möglich. Danke für Ihre Teilnahme.',
    fixErrors: 'Einige Antworten sind unvollständig. Bitte prüfen Sie die markierten Fragen.',
    required: 'Diese Frage ist ein Pflichtfeld', invalid_email: 'Bitte geben Sie eine gültige E-Mail-Adresse ein', invalid_phone: 'Bitte geben Sie eine gültige Telefonnummer ein',
    invalid_number: 'Bitte geben Sie eine Zahl ein', invalid_date: 'Bitte wählen Sie ein gültiges Datum', too_few: 'Bitte wählen Sie mindestens {min} aus',
    too_many: 'Bitte wählen Sie höchstens {max} aus', too_short: 'Bitte mindestens {min} Zeichen eingeben', too_long: 'Bitte höchstens {max} Zeichen eingeben',
    out_of_range: 'Bitte einen Wert zwischen {min} und {max} eingeben', invalid_option: 'Diese Option ist ungültig. Bitte erneut wählen', other_required: 'Bitte ergänzen Sie Ihre Angabe zu „{opt}“'
};

const fr: Dict = {
    next: 'Suivant', back: 'Retour', submit: 'Envoyer', submitting: 'Envoi en cours…', retry: 'Réessayer', close: 'Fermer', language: 'Langue',
    stepOf: 'Étape {x} sur {y}', selectPlaceholder: 'Sélectionnez une option', otherPlaceholder: 'Précisez', requiredMark: ' (obligatoire)', start: 'Commencer', copy: 'Copier', copied: 'Copié',
    chooseUpTo: 'Jusqu’à {max} choix', chooseAtLeast: 'Au moins {min} choix', chooseRange: 'Entre {min} et {max} choix',
    submitFailed: 'Votre réponse n’a pas été envoyée', submitFailedHint: 'Vérifiez votre connexion et réessayez. Vos réponses sont conservées.',
    redirecting: 'Redirection dans {n} s…', branding: 'Propulsé par Kumi',
    pausedTitle: 'Ce questionnaire est en pause', pausedMessage: 'Il n’accepte pas de réponses pour le moment. Revenez un peu plus tard.',
    endedTitle: 'Ce questionnaire est clos', endedMessage: 'La date limite est passée. Merci de votre intérêt.',
    limitTitle: 'Ce questionnaire est clos', limitMessage: 'Le nombre maximal de réponses est atteint. Merci de votre intérêt.',
    doneTitle: 'Vous avez déjà répondu', doneMessage: 'Une seule réponse est possible par personne. Merci de votre participation.',
    fixErrors: 'Certaines réponses sont à vérifier. Consultez les questions signalées.',
    required: 'Cette question est obligatoire', invalid_email: 'Saisissez une adresse e-mail valide', invalid_phone: 'Saisissez un numéro de téléphone valide',
    invalid_number: 'Saisissez un nombre', invalid_date: 'Choisissez une date valide', too_few: 'Choisissez-en au moins {min}',
    too_many: 'Choisissez-en {max} au maximum', too_short: 'Saisissez au moins {min} caractères', too_long: 'Ne dépassez pas {max} caractères',
    out_of_range: 'Saisissez une valeur entre {min} et {max}', invalid_option: 'Cette option n’est pas valide. Choisissez-en une autre', other_required: 'Merci de préciser « {opt} »'
};

// 数字一律用 0–9（不用 ٠–٩），和 NPS / 量表按钮一致。
const ar: Dict = {
    next: 'التالي', back: 'السابق', submit: 'إرسال', submitting: 'جارٍ الإرسال…', retry: 'إعادة المحاولة', close: 'إغلاق', language: 'اللغة',
    stepOf: 'الخطوة {x} من {y}', selectPlaceholder: 'اختر خيارًا', otherPlaceholder: 'يُرجى التحديد', requiredMark: ' (إلزامي)', start: 'ابدأ', copy: 'نسخ', copied: 'تم النسخ',
    chooseUpTo: 'اختر حتى {max}', chooseAtLeast: 'اختر {min} على الأقل', chooseRange: 'اختر من {min} إلى {max}',
    submitFailed: 'لم يتم إرسال إجابتك', submitFailedHint: 'تحقّق من اتصالك بالإنترنت وحاول مرة أخرى. إجاباتك محفوظة.',
    redirecting: 'جارٍ التحويل خلال {n} ث…', branding: 'مقدَّم من Kumi',
    pausedTitle: 'هذا الاستبيان متوقف مؤقتًا', pausedMessage: 'لا يستقبل الاستبيان إجابات حاليًا. يُرجى العودة لاحقًا.',
    endedTitle: 'تم إغلاق هذا الاستبيان', endedMessage: 'انتهت المهلة المحددة. شكرًا لاهتمامك.',
    limitTitle: 'تم إغلاق هذا الاستبيان', limitMessage: 'وصل الاستبيان إلى الحد الأقصى من الإجابات. شكرًا لاهتمامك.',
    doneTitle: 'لقد أجبت بالفعل', doneMessage: 'يُسمح بإجابة واحدة فقط لكل شخص. شكرًا لمشاركتك.',
    fixErrors: 'بعض الإجابات تحتاج إلى مراجعة. يُرجى التحقق من الأسئلة المميّزة باللون الأحمر.',
    required: 'هذا السؤال إلزامي', invalid_email: 'أدخل عنوان بريد إلكتروني صحيحًا', invalid_phone: 'أدخل رقم هاتف صحيحًا',
    invalid_number: 'أدخل رقمًا', invalid_date: 'اختر تاريخًا صحيحًا', too_few: 'اختر {min} على الأقل',
    too_many: 'لا يمكنك اختيار أكثر من {max}', too_short: 'أدخل {min} أحرف على الأقل', too_long: 'يجب ألا يتجاوز النص {max} حرفًا',
    out_of_range: 'أدخل قيمة بين {min} و{max}', invalid_option: 'هذا الخيار غير صالح. يُرجى الاختيار مرة أخرى', other_required: 'يُرجى إضافة تفاصيل لـ «{opt}»'
};

const DICTS: Record<Locale, Dict> = { 'zh-CN': zh, 'en-US': en, 'ja-JP': ja, 'ko-KR': ko, 'de-DE': de, 'fr-FR': fr, 'ar': ar };

export function sys(locale: Locale, key: SysKey, vars?: Record<string, string | number>): string {
    const s = (DICTS[locale] ?? en)[key] ?? en[key] ?? key;
    if (!vars) return s;
    return s.replace(/\{(\w+)\}/g, (m, k: string) => (k in vars ? String(vars[k]) : m));
}
