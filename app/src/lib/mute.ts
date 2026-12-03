// ミュートの純粋ロジック(判定・期限・マージ・import/export)。
// Reactにもアプリにも依存させない: tests/mute.test.mjs がNodeの型ストリップでこのファイルを直接読むので、
// importを持たず、enum等の消去できない構文も使わない。時刻は常に引数(ms)で受け、Date.now()を直接呼ばない

export type MuteStrength = 'soft' | 'hard'
// none=そのまま表示 / soft=1行の枠に畳む / hard=痕跡なく消す
export type MuteDecision = 'none' | MuteStrength

// expiresはエポックms。nullは無期限
export interface WordMute {
    text: string
    strength: MuteStrength
    expires: number | null
}

// idは投稿者の識別子。concrntユーザーはccid、ブリッジ経由の投稿はAPのactor URL/BlueskyのDID
export interface UserMute {
    id: string
    strength: MuteStrength
    expires: number | null
}

// (user, icon)の組が登録キー。iconはiconIdOfで正規化した画像の識別子
export interface IconMute {
    user: string
    icon: string
    expires: number | null
}

export interface MuteRules {
    words: WordMute[]
    users: UserMute[]
    icons: IconMute[]
}

// 判定に使う、投稿から取り出した最小限の情報。authorsはユーザーミュートと突き合わせる識別子、
// textsは単語ミュートと突き合わせる本文(表示名やプロフィール文は含めない)
export interface MuteSubject {
    authors: string[]
    texts: string[]
}

// Preferenceに保存する形(contexts/Preference.tsxのmutedUsers / mutedWords / mutedIcons)。
// ユーザーミュートは既存のmutedUsers(ccidの文字列の配列)をそのまま土台にする: 文字列の要素は
// 「強さhard・無期限のユーザーミュート」として有効で、強さか期限が既定と違う登録だけがUserMuteのオブジェクトで並ぶ。
// 既存の要素を書き換える移行は行わない(rulesFromPreferenceが読み、preferenceFromRulesが同じ形で書き戻す)
export type StoredUserMute = string | UserMute

// Preferenceのミュート3項目。cckvから同期される値は何が入っているか分からないのでunknownで受ける
export interface StoredMute {
    mutedUsers: unknown
    mutedWords: unknown
    mutedIcons: unknown
}

export const emptyRules = (): MuteRules => ({ words: [], users: [], icons: [] })

// ---- 期限 ----

export type ExpiryOption = 'never' | 'day' | 'week' | 'month'

const DAY_MS = 24 * 60 * 60 * 1000
// 暦ではなく固定日数(1か月=30日)
const EXPIRY_MS: Record<Exclude<ExpiryOption, 'never'>, number> = {
    day: DAY_MS,
    week: 7 * DAY_MS,
    month: 30 * DAY_MS
}

export const expiresAfter = (option: ExpiryOption, now: number): number | null =>
    option === 'never' ? null : now + EXPIRY_MS[option]

const isActive = (expires: number | null, now: number): boolean => expires === null || expires > now

// 無期限(null)はどの期限より遅い
const laterExpiry = (a: number | null, b: number | null): number | null =>
    a === null || b === null ? null : Math.max(a, b)

// 次に失効する時刻(無期限のみ・空ならnull)
export const nextExpiry = (rules: MuteRules, now: number): number | null => {
    let next: number | null = null
    for (const { expires } of [...rules.words, ...rules.users, ...rules.icons]) {
        if (expires !== null && expires > now && (next === null || expires < next)) next = expires
    }
    return next
}

export const pruneExpired = (rules: MuteRules, now: number): MuteRules => {
    const words = rules.words.filter((r) => isActive(r.expires, now))
    const users = rules.users.filter((r) => isActive(r.expires, now))
    const icons = rules.icons.filter((r) => isActive(r.expires, now))
    // 失効が無ければ同じ参照を返す(購読側の無駄な再レンダーを避ける)
    if (
        words.length === rules.words.length &&
        users.length === rules.users.length &&
        icons.length === rules.icons.length
    ) {
        return rules
    }
    return { words, users, icons }
}

// ---- アイコンの識別子 ----

// アイコン画像の識別子。画像の中身を表す識別子が取れるときはそれを使い(ccfsのblobハッシュ。
// 所有者やhintの表記ゆれに左右されない)、取れなければ画像の参照(URL)をそのまま使う
export const iconIdOf = (src: string): string => {
    const m = /^ccfs:\/\/[^/@]+(?:@[^/]+)?\/(?:[^/]+\/)?([^/?#]+)$/.exec(src)
    return m ? `ccfs:${m[1]}` : src
}

const iconKey = (user: string, icon: string): string => `${user}\u0000${icon}`

// アバター描画ごとに引くので、(user, icon) → 期限 の索引にしておく。失効の判定は引くときの時刻で行う
export type IconMuteIndex = Map<string, number | null>

export const iconMuteIndex = (rules: MuteRules): IconMuteIndex => {
    const index: IconMuteIndex = new Map()
    for (const { user, icon, expires } of rules.icons) {
        const key = iconKey(user, icon)
        index.set(key, index.has(key) ? laterExpiry(index.get(key) ?? null, expires) : expires)
    }
    return index
}

export const isIconMuted = (index: IconMuteIndex, user: string, src: string | undefined, now: number): boolean => {
    if (src === undefined || src === '') return false
    const expires = index.get(iconKey(user, iconIdOf(src)))
    return expires !== undefined && isActive(expires, now)
}

// ---- 判定 ----

const wordKey = (text: string): string => text.toLowerCase()

// 拡散(リルート・リポスト・ブースト)された投稿の判定情報。拡散した人を元投稿の投稿者の前に加える。
// 拡散は元投稿そのものが行に出るので、拡散した人と元投稿の投稿者のどちらのユーザーミュートにも当てる。
// 本文は元投稿のものだけ(拡散には自分の本文がない)。識別子が無い拡散者は無視し、重複は1つにまとめる
export const withSharers = (subject: MuteSubject, sharers: readonly (string | undefined)[]): MuteSubject => {
    const added = sharers.filter((id): id is string => !!id)
    if (added.length === 0) return subject
    return { authors: [...new Set([...added, ...subject.authors])], texts: subject.texts }
}

// ユーザーミュートと単語ミュートの両方に当たったらhardが勝つ
export const decide = (rules: MuteRules, subject: MuteSubject, now: number): MuteDecision => {
    let decision: MuteDecision = 'none'
    for (const rule of rules.users) {
        if (!isActive(rule.expires, now) || !subject.authors.includes(rule.id)) continue
        if (rule.strength === 'hard') return 'hard'
        decision = 'soft'
    }
    const bodies = subject.texts.map(wordKey)
    if (bodies.length === 0) return decision
    for (const rule of rules.words) {
        if (!isActive(rule.expires, now)) continue
        const needle = wordKey(rule.text)
        if (!bodies.some((body) => body.includes(needle))) continue
        if (rule.strength === 'hard') return 'hard'
        decision = 'soft'
    }
    return decision
}

// ---- 登録・編集 ----

// 同じ対象の再登録はマージする: 強さはhard優先、期限は遅い方(無期限が最も遅い)。
// 失効済みの登録は存在しないものとして扱い、失効済みの期限での登録は無視する。
// mergeXxxは検証も失効の判定もしない(rulesFromPreferenceも使う)

const mergeWord = (words: WordMute[], rule: WordMute): WordMute[] => {
    const existing = words.find((r) => wordKey(r.text) === wordKey(rule.text))
    if (!existing) return [...words, rule]
    const merged: WordMute = {
        text: existing.text,
        strength: existing.strength === 'hard' ? 'hard' : rule.strength,
        expires: laterExpiry(existing.expires, rule.expires)
    }
    return words.map((r) => (r === existing ? merged : r))
}

const mergeUser = (users: UserMute[], rule: UserMute): UserMute[] => {
    const existing = users.find((r) => r.id === rule.id)
    if (!existing) return [...users, rule]
    const merged: UserMute = {
        id: rule.id,
        strength: existing.strength === 'hard' ? 'hard' : rule.strength,
        expires: laterExpiry(existing.expires, rule.expires)
    }
    return users.map((r) => (r === existing ? merged : r))
}

const mergeIcon = (icons: IconMute[], rule: IconMute): IconMute[] => {
    const existing = icons.find((r) => r.user === rule.user && r.icon === rule.icon)
    if (!existing) return [...icons, rule]
    const merged: IconMute = { ...rule, expires: laterExpiry(existing.expires, rule.expires) }
    return icons.map((r) => (r === existing ? merged : r))
}

export const addWord = (
    rules: MuteRules,
    text: string,
    strength: MuteStrength,
    expires: number | null,
    now: number
): MuteRules => {
    const current = pruneExpired(rules, now)
    if (text.trim() === '' || !isActive(expires, now)) return current
    return { ...current, words: mergeWord(current.words, { text, strength, expires }) }
}

export const addUser = (
    rules: MuteRules,
    id: string,
    strength: MuteStrength,
    expires: number | null,
    now: number
): MuteRules => {
    const current = pruneExpired(rules, now)
    if (id === '' || !isActive(expires, now)) return current
    return { ...current, users: mergeUser(current.users, { id, strength, expires }) }
}

// iconは参照(URL)でも識別子でも受け、iconIdOfで正規化して保存する
export const addIcon = (
    rules: MuteRules,
    user: string,
    icon: string,
    expires: number | null,
    now: number
): MuteRules => {
    const current = pruneExpired(rules, now)
    if (user === '' || icon === '' || !isActive(expires, now)) return current
    return { ...current, icons: mergeIcon(current.icons, { user, icon: iconIdOf(icon), expires }) }
}

export const removeWord = (rules: MuteRules, text: string): MuteRules => ({
    ...rules,
    words: rules.words.filter((r) => wordKey(r.text) !== wordKey(text))
})

export const removeUser = (rules: MuteRules, id: string): MuteRules => ({
    ...rules,
    users: rules.users.filter((r) => r.id !== id)
})

export const removeIcon = (rules: MuteRules, user: string, icon: string): MuteRules => ({
    ...rules,
    icons: rules.icons.filter((r) => !(r.user === user && r.icon === iconIdOf(icon)))
})

// 設定画面からの変更。マージではなく指定どおりに置き換える(期限を短くすることもできる)
export const updateWord = (
    rules: MuteRules,
    text: string,
    patch: Partial<Pick<WordMute, 'strength' | 'expires'>>
): MuteRules => ({
    ...rules,
    words: rules.words.map((r) => (wordKey(r.text) === wordKey(text) ? { ...r, ...patch } : r))
})

export const updateUser = (
    rules: MuteRules,
    id: string,
    patch: Partial<Pick<UserMute, 'strength' | 'expires'>>
): MuteRules => ({
    ...rules,
    users: rules.users.map((r) => (r.id === id ? { ...r, ...patch } : r))
})

export const updateIcon = (
    rules: MuteRules,
    user: string,
    icon: string,
    patch: Pick<IconMute, 'expires'>
): MuteRules => ({
    ...rules,
    icons: rules.icons.map((r) => (r.user === user && r.icon === iconIdOf(icon) ? { ...r, ...patch } : r))
})

// ---- 一行形式のimport ----

// 1行1単語。空行は飛ばし、前後の空白は取る。強さ・期限は画面で選んだ値を全行に当てる
export const importLines = (
    rules: MuteRules,
    text: string,
    strength: MuteStrength,
    expires: number | null,
    now: number
): { rules: MuteRules; imported: number } => {
    const words = text
        .split(/\r\n|\r|\n/)
        .map((line) => line.trim())
        .filter((line) => line !== '')
    let next = rules
    for (const word of words) next = addWord(next, word, strength, expires, now)
    return { rules: next, imported: words.length }
}

// ---- JSON export / import ----

export const MUTE_FORMAT = 'arakoshi-mute'
export const MUTE_FORMAT_VERSION = 1

const pad = (n: number, width = 2): string => String(n).padStart(width, '0')

// 期限をISO 8601(オフセット付き)にする。秒・ミリ秒が0なら省く(`2026-12-09T15:00+09:00`)。
// offsetMinutesは出力するUTCからの差(分)。省略時は端末のタイムゾーン
export const formatExpires = (ms: number, offsetMinutes?: number): string => {
    const offset = offsetMinutes ?? -new Date(ms).getTimezoneOffset()
    const d = new Date(ms + offset * 60_000)
    let out = `${pad(d.getUTCFullYear(), 4)}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}T${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}`
    if (d.getUTCSeconds() !== 0 || d.getUTCMilliseconds() !== 0) {
        out += `:${pad(d.getUTCSeconds())}`
        if (d.getUTCMilliseconds() !== 0) out += `.${pad(d.getUTCMilliseconds(), 3)}`
    }
    const abs = Math.abs(offset)
    return out + (offset === 0 ? 'Z' : `${offset < 0 ? '-' : '+'}${pad(Math.floor(abs / 60))}:${pad(abs % 60)}`)
}

const EXPIRES_PATTERN = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,9}))?)?(Z|[+-]\d{2}:\d{2})$/

// ISO 8601(オフセット必須・秒省略可)をエポックmsにする。暦として存在しない日時(2月31日など)はnull。
// Date.parseは2月31日を3月3日に繰り上げるので使わず、成分から組み立てて検算する
export const parseExpires = (value: string): number | null => {
    const m = EXPIRES_PATTERN.exec(value)
    if (!m) return null
    const [year, month, day, hour, minute] = m.slice(1, 6).map(Number)
    const second = m[6] === undefined ? 0 : Number(m[6])
    const millisecond = m[7] === undefined ? 0 : Number(m[7].padEnd(3, '0').slice(0, 3))
    let offset = 0
    if (m[8] !== 'Z') {
        const [oh, om] = m[8].slice(1).split(':').map(Number)
        if (oh > 23 || om > 59) return null
        offset = (m[8][0] === '-' ? -1 : 1) * (oh * 60 + om)
    }
    if (month < 1 || month > 12 || hour > 23 || minute > 59 || second > 59) return null
    const t = new Date(0)
    t.setUTCFullYear(year, month - 1, day)
    t.setUTCHours(hour, minute, second, millisecond)
    if (t.getUTCMonth() !== month - 1 || t.getUTCDate() !== day) return null
    return t.getTime() - offset * 60_000
}

export const exportRules = (rules: MuteRules, now: number, offsetMinutes?: number): string => {
    const active = pruneExpired(rules, now)
    const expires = (ms: number | null) => (ms === null ? null : formatExpires(ms, offsetMinutes))
    return JSON.stringify(
        {
            format: MUTE_FORMAT,
            version: MUTE_FORMAT_VERSION,
            words: active.words.map((r) => ({ text: r.text, strength: r.strength, expires: expires(r.expires) })),
            users: active.users.map((r) => ({ id: r.id, strength: r.strength, expires: expires(r.expires) })),
            icons: active.icons.map((r) => ({ user: r.user, icon: r.icon, expires: expires(r.expires) }))
        },
        null,
        2
    )
}

export type ImportErrorCode = 'not-json' | 'not-object' | 'wrong-format' | 'unsupported-version' | 'bad-section'
export type ImportProblemReason = 'not-object' | 'bad-text' | 'bad-id' | 'bad-icon' | 'bad-strength' | 'bad-expires'

// 取り込めなかった要素。nameは対象の名前(単語・ユーザーID等)で、取り出せないときは位置(#N)
export interface ImportProblem {
    section: 'words' | 'users' | 'icons'
    index: number
    name: string
    reason: ImportProblemReason
}

export type ImportJsonResult =
    // 文書全体が壊れている: 何も変更しない
    | { ok: false; error: ImportErrorCode }
    // imported=取り込んだ(既存とのマージを含む)要素数、expired=期限切れで取り込まなかった要素数
    | { ok: true; rules: MuteRules; imported: number; expired: number; problems: ImportProblem[] }

const isRecord = (value: unknown): value is Record<string, unknown> =>
    typeof value === 'object' && value !== null && !Array.isArray(value)

const isNonEmptyString = (value: unknown): value is string => typeof value === 'string' && value.trim() !== ''

const isStrength = (value: unknown): value is MuteStrength => value === 'soft' || value === 'hard'

// 一要素の検証。expiresは null(無期限)か、parseExpiresで読める文字列
type Checked<T> = { ok: true; value: T } | { ok: false; reason: ImportProblemReason }

const checkExpires = (value: unknown): Checked<number | null> => {
    if (value === null) return { ok: true, value: null }
    const parsed = typeof value === 'string' ? parseExpires(value) : null
    return parsed === null ? { ok: false, reason: 'bad-expires' } : { ok: true, value: parsed }
}

const checkWord = (el: Record<string, unknown>): Checked<WordMute> => {
    if (!isNonEmptyString(el.text)) return { ok: false, reason: 'bad-text' }
    if (!isStrength(el.strength)) return { ok: false, reason: 'bad-strength' }
    const expires = checkExpires(el.expires)
    return expires.ok ? { ok: true, value: { text: el.text, strength: el.strength, expires: expires.value } } : expires
}

const checkUser = (el: Record<string, unknown>): Checked<UserMute> => {
    if (!isNonEmptyString(el.id)) return { ok: false, reason: 'bad-id' }
    if (!isStrength(el.strength)) return { ok: false, reason: 'bad-strength' }
    const expires = checkExpires(el.expires)
    return expires.ok ? { ok: true, value: { id: el.id, strength: el.strength, expires: expires.value } } : expires
}

const checkIcon = (el: Record<string, unknown>): Checked<IconMute> => {
    if (!isNonEmptyString(el.user)) return { ok: false, reason: 'bad-id' }
    if (!isNonEmptyString(el.icon)) return { ok: false, reason: 'bad-icon' }
    const expires = checkExpires(el.expires)
    return expires.ok ? { ok: true, value: { user: el.user, icon: el.icon, expires: expires.value } } : expires
}

const targetName = (el: unknown, fields: string[], index: number): string => {
    if (isRecord(el)) {
        const parts = fields.map((f) => el[f]).filter((v): v is string => typeof v === 'string' && v !== '')
        if (parts.length === fields.length) return parts.join(' / ')
    }
    return `#${index + 1}`
}

// 厳密に検証して既存にマージする。文書全体が壊れていれば{ok:false}(呼び出し側は何も変えない)。
// 個々の要素だけが不正なら、その要素を名前つきで報告し、残りは取り込む
export const importJson = (rules: MuteRules, text: string, now: number): ImportJsonResult => {
    let doc: unknown
    try {
        doc = JSON.parse(text)
    } catch {
        return { ok: false, error: 'not-json' }
    }
    if (!isRecord(doc)) return { ok: false, error: 'not-object' }
    if (doc.format !== MUTE_FORMAT) return { ok: false, error: 'wrong-format' }
    if (doc.version !== MUTE_FORMAT_VERSION) return { ok: false, error: 'unsupported-version' }
    // 配列の欠落は空として扱うが、あるのに配列でないものは壊れた文書とみなす
    for (const section of ['words', 'users', 'icons']) {
        if (doc[section] !== undefined && !Array.isArray(doc[section])) return { ok: false, error: 'bad-section' }
    }

    let next = pruneExpired(rules, now)
    let imported = 0
    let expired = 0
    const problems: ImportProblem[] = []

    const each = <T>(
        section: ImportProblem['section'],
        fields: string[],
        check: (el: Record<string, unknown>) => Checked<T>,
        expiresOf: (value: T) => number | null,
        apply: (rules: MuteRules, value: T) => MuteRules
    ) => {
        const elements: unknown[] = Array.isArray(doc[section]) ? doc[section] : []
        elements.forEach((el, index) => {
            const checked = isRecord(el) ? check(el) : ({ ok: false, reason: 'not-object' } as const)
            if (!checked.ok) {
                problems.push({ section, index, name: targetName(el, fields, index), reason: checked.reason })
            } else if (!isActive(expiresOf(checked.value), now)) {
                expired++
            } else {
                next = apply(next, checked.value)
                imported++
            }
        })
    }

    each(
        'words',
        ['text'],
        checkWord,
        (v) => v.expires,
        (r, v) => addWord(r, v.text, v.strength, v.expires, now)
    )
    each(
        'users',
        ['id'],
        checkUser,
        (v) => v.expires,
        (r, v) => addUser(r, v.id, v.strength, v.expires, now)
    )
    each(
        'icons',
        ['user', 'icon'],
        checkIcon,
        (v) => v.expires,
        (r, v) => addIcon(r, v.user, v.icon, v.expires, now)
    )

    return { ok: true, rules: next, imported, expired, problems }
}

// ---- Preferenceの保存データの読み書き ----

const isExpires = (value: unknown): value is number | null =>
    value === null || (typeof value === 'number' && Number.isFinite(value))

// mutedUsersの1要素をUserMuteにする。文字列は既存のmutedUsersの要素で、強さhard・無期限。使えない要素はnull
const userMuteOf = (entry: unknown): UserMute | null => {
    if (typeof entry === 'string')
        return isNonEmptyString(entry) ? { id: entry, strength: 'hard', expires: null } : null
    if (isRecord(entry) && isNonEmptyString(entry.id) && isStrength(entry.strength) && isExpires(entry.expires)) {
        return { id: entry.id, strength: entry.strength, expires: entry.expires }
    }
    return null
}

const wordMuteOf = (entry: unknown): WordMute | null =>
    isRecord(entry) && isNonEmptyString(entry.text) && isStrength(entry.strength) && isExpires(entry.expires)
        ? { text: entry.text, strength: entry.strength, expires: entry.expires }
        : null

const iconMuteOf = (entry: unknown): IconMute | null =>
    isRecord(entry) && isNonEmptyString(entry.user) && isNonEmptyString(entry.icon) && isExpires(entry.expires)
        ? { user: entry.user, icon: entry.icon, expires: entry.expires }
        : null

// Preferenceの中身(壊れていたり、他の端末・古い版が書いた形だったりしうる)から、使える要素だけを拾ってMuteRulesにする。
// 同じ対象が重複していれば(旧版が文字列を足した場合など)マージする。失効の判定はしない
export const rulesFromPreference = (stored: StoredMute): MuteRules => {
    const collect = <T>(
        value: unknown,
        read: (entry: unknown) => T | null,
        merge: (list: T[], rule: T) => T[]
    ): T[] => {
        let list: T[] = []
        for (const entry of Array.isArray(value) ? value : []) {
            const rule = read(entry)
            if (rule !== null) list = merge(list, rule)
        }
        return list
    }
    return {
        users: collect(stored.mutedUsers, userMuteOf, mergeUser),
        words: collect(stored.mutedWords, wordMuteOf, mergeWord),
        icons: collect(stored.mutedIcons, iconMuteOf, mergeIcon)
    }
}

// MuteRulesをPreferenceの形に戻す。強さhard・無期限のユーザーミュートは、既存のmutedUsersと同じく文字列で置く
// (既存の文字列は読んで書き戻しても文字列のまま。同じ文書を読む旧版のクライアントにも通常の形で見える)
export const preferenceFromRules = (
    rules: MuteRules
): { mutedUsers: StoredUserMute[]; mutedWords: WordMute[]; mutedIcons: IconMute[] } => ({
    mutedUsers: rules.users.map((r) => (r.strength === 'hard' && r.expires === null ? r.id : r)),
    mutedWords: rules.words,
    mutedIcons: rules.icons
})
