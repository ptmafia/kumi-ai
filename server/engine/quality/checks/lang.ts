/**
 * 给模型看的提醒用哪一份：固定英文（fix/reply-language）。不按猜测的用户语言挑；英文提醒里写明「按用户的语言写，不按这条提醒的语言」，
 * 管线最后统一附上用户原话（withLanguageAnchor）。
 */
export const NOTE_LANG = "en" as const;
