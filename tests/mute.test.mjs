import assert from 'node:assert/strict'
import test from 'node:test'
import { URL } from 'node:url'

// ミュートの純粋ロジック。Nodeの型ストリップでTypeScriptソースをそのまま読む(importを持たないモジュール)
const mute = await import(new URL('../app/src/lib/mute.ts', import.meta.url).href)

const {
    addIcon,
    addUser,
    addWord,
    decide,
    emptyRules,
    exportRules,
    expiresAfter,
    formatExpires,
    iconIdOf,
    iconMuteIndex,
    importJson,
    importLines,
    isIconMuted,
    nextExpiry,
    parseExpires,
    preferenceFromRules,
    pruneExpired,
    removeUser,
    rulesFromPreference,
    updateUser,
    updateWord,
    withSharers
} = mute

const NOW = Date.parse('2026-12-02T00:00:00Z')
const DAY = 24 * 60 * 60 * 1000
const subject = (authors, ...texts) => ({ authors, texts })

test('user mute: matches the author, ignores other authors', () => {
    const rules = addUser(emptyRules(), 'con1alice', 'hard', null, NOW)
    assert.equal(decide(rules, subject(['con1alice'], 'hello'), NOW), 'hard')
    assert.equal(decide(rules, subject(['con1bob'], 'hello'), NOW), 'none')
    // 引用・リプライをした側の投稿(authorsに含まれない)は対象外
    assert.equal(decide(rules, subject(['con1carol'], 'replying to alice'), NOW), 'none')
})

test('user mute: a shared (reposted/boosted) post matches either the sharer or the original author', () => {
    const original = subject(['did:plc:alice'], 'hello')
    // 元投稿の投稿者をミュートしていれば、誰が拡散しても当たる
    const aliceMuted = addUser(emptyRules(), 'did:plc:alice', 'hard', null, NOW)
    assert.equal(decide(aliceMuted, withSharers(original, ['did:plc:bob']), NOW), 'hard')
    // 拡散した人をミュートしていれば、元投稿が別の人でも当たる(本人が拡散した投稿を隠す)
    const bobMuted = addUser(emptyRules(), 'did:plc:bob', 'hard', null, NOW)
    assert.equal(decide(bobMuted, withSharers(original, ['did:plc:bob']), NOW), 'hard')
    // 拡散者を渡さなければ従来どおり元の投稿者だけ
    assert.equal(decide(bobMuted, original, NOW), 'none')
    assert.equal(decide(bobMuted, withSharers(original, [undefined]), NOW), 'none')
    // 拡散した人の強さがそのまま効く(softなら畳む)
    const bobSoft = addUser(emptyRules(), 'did:plc:bob', 'soft', null, NOW)
    assert.equal(decide(bobSoft, withSharers(original, ['did:plc:bob']), NOW), 'soft')
    // 無関係な人の拡散は対象外
    assert.equal(decide(bobMuted, withSharers(original, ['did:plc:carol']), NOW), 'none')
})

test('withSharers: puts the sharer first, dedupes, keeps texts, ignores missing ids', () => {
    const original = subject(['a'], 'body')
    assert.deepEqual(withSharers(original, ['s']), { authors: ['s', 'a'], texts: ['body'] })
    // 自分の投稿を自分で拡散しても、識別子は1つ
    assert.deepEqual(withSharers(original, ['a']), { authors: ['a'], texts: ['body'] })
    // 識別子が無い/空の拡散者は無視。何も足さないときは同じ参照を返す(取得失敗の印が付いた参照を壊さない)
    assert.equal(withSharers(original, []), original)
    assert.equal(withSharers(original, [undefined, '']), original)
    // 元の投稿者が取れていない(authorsが空)ときも、拡散者だけで判定できる
    assert.deepEqual(withSharers(subject([], 'body'), ['s']), { authors: ['s'], texts: ['body'] })
    // 渡した判定情報は書き換えない
    assert.deepEqual(original, { authors: ['a'], texts: ['body'] })
})

test('word mute: case-insensitive substring match on body text only', () => {
    const rules = addWord(emptyRules(), 'Spoiler', 'soft', null, NOW)
    assert.equal(decide(rules, subject(['x'], 'this is a SPOILER alert'), NOW), 'soft')
    assert.equal(decide(rules, subject(['x'], 'no-spoilers-here'), NOW), 'soft')
    assert.equal(decide(rules, subject(['x'], 'nothing to see'), NOW), 'none')
    // 本文がない(表示名やプロフィール文は渡されない)投稿には効かない
    assert.equal(decide(rules, subject(['spoiler']), NOW), 'none')
    // 複数の本文(リルート先など)のどれかに当たれば当たり
    assert.equal(decide(rules, subject(['x'], 'quote', 'the Spoiler'), NOW), 'soft')
})

test('word mute: empty and whitespace-only words are rejected', () => {
    assert.deepEqual(addWord(emptyRules(), '', 'hard', null, NOW), emptyRules())
    assert.deepEqual(addWord(emptyRules(), '  \t', 'hard', null, NOW), emptyRules())
    const rules = addWord(emptyRules(), 'x', 'hard', null, NOW)
    assert.equal(decide(rules, subject(['a'], ''), NOW), 'none')
})

test('hard wins over soft across user and word mutes', () => {
    const soft = addWord(addUser(emptyRules(), 'con1alice', 'soft', null, NOW), 'foo', 'hard', null, NOW)
    assert.equal(decide(soft, subject(['con1alice'], 'foo'), NOW), 'hard')
    assert.equal(decide(soft, subject(['con1alice'], 'bar'), NOW), 'soft')
    const reverse = addWord(addUser(emptyRules(), 'con1alice', 'hard', null, NOW), 'foo', 'soft', null, NOW)
    assert.equal(decide(reverse, subject(['con1alice'], 'foo'), NOW), 'hard')
    assert.equal(decide(reverse, subject(['con1bob'], 'foo'), NOW), 'soft')
})

test('expiry: day / week / month are fixed durations, month is exactly 30 days', () => {
    assert.equal(expiresAfter('never', NOW), null)
    assert.equal(expiresAfter('day', NOW), NOW + DAY)
    assert.equal(expiresAfter('week', NOW), NOW + 7 * DAY)
    assert.equal(expiresAfter('month', NOW), NOW + 30 * DAY)
    // 暦の月ではない: 2026-12-02 の翌月同日(2027-01-02)ではなく30日後(2027-01-01)
    assert.equal(new Date(expiresAfter('month', NOW)).toISOString(), '2027-01-01T00:00:00.000Z')
})

test('expiry: expired registrations stop applying and are removed', () => {
    let rules = addUser(emptyRules(), 'con1alice', 'hard', expiresAfter('day', NOW), NOW)
    rules = addWord(rules, 'foo', 'hard', expiresAfter('week', NOW), NOW)
    rules = addIcon(rules, 'con1alice', 'https://img/a.png', expiresAfter('day', NOW), NOW)
    rules = addUser(rules, 'con1bob', 'hard', null, NOW)

    assert.equal(nextExpiry(rules, NOW), NOW + DAY)
    assert.equal(decide(rules, subject(['con1alice']), NOW + DAY - 1), 'hard')
    // 期限ちょうどから無効(removal前でもdecideは見ない)
    assert.equal(decide(rules, subject(['con1alice']), NOW + DAY), 'none')
    assert.equal(decide(rules, subject([], 'foo'), NOW + DAY), 'hard')

    const afterDay = pruneExpired(rules, NOW + DAY)
    assert.equal(afterDay.users.length, 1)
    assert.equal(afterDay.icons.length, 0)
    assert.equal(afterDay.words.length, 1)
    const afterWeek = pruneExpired(rules, NOW + 7 * DAY)
    assert.equal(afterWeek.words.length, 0)
    assert.deepEqual(afterWeek.users, [{ id: 'con1bob', strength: 'hard', expires: null }])
    // 失効が無ければ同じ参照
    assert.equal(pruneExpired(rules, NOW), rules)
    assert.equal(nextExpiry(afterWeek, NOW + 7 * DAY), null)
})

test('expiry: an already-expired registration is ignored and does not merge', () => {
    let rules = addUser(emptyRules(), 'con1alice', 'hard', NOW + 1000, NOW)
    // 失効後の再登録は、失効済みのhardを引き継がない
    rules = addUser(rules, 'con1alice', 'soft', null, NOW + 2000)
    assert.deepEqual(rules.users, [{ id: 'con1alice', strength: 'soft', expires: null }])
    assert.deepEqual(addUser(emptyRules(), 'con1alice', 'hard', NOW - 1, NOW), emptyRules())
})

test('merge: soft+hard keeps hard, expiry keeps the later one, unlimited is latest', () => {
    let rules = addWord(emptyRules(), 'foo', 'hard', NOW + DAY, NOW)
    rules = addWord(rules, 'FOO', 'soft', NOW + 7 * DAY, NOW)
    assert.deepEqual(rules.words, [{ text: 'foo', strength: 'hard', expires: NOW + 7 * DAY }])
    rules = addWord(rules, 'foo', 'soft', NOW + DAY, NOW)
    assert.deepEqual(rules.words, [{ text: 'foo', strength: 'hard', expires: NOW + 7 * DAY }])
    rules = addWord(rules, 'foo', 'soft', null, NOW)
    assert.deepEqual(rules.words, [{ text: 'foo', strength: 'hard', expires: null }])
    rules = addWord(rules, 'foo', 'soft', NOW + DAY, NOW)
    assert.equal(rules.words[0].expires, null)

    let users = addUser(emptyRules(), 'u', 'soft', NOW + DAY, NOW)
    users = addUser(users, 'u', 'hard', NOW + 2 * DAY, NOW)
    assert.deepEqual(users.users, [{ id: 'u', strength: 'hard', expires: NOW + 2 * DAY }])

    let icons = addIcon(emptyRules(), 'u', 'https://img/a.png', NOW + DAY, NOW)
    icons = addIcon(icons, 'u', 'https://img/a.png', null, NOW)
    assert.deepEqual(icons.icons, [{ user: 'u', icon: 'https://img/a.png', expires: null }])
})

test('settings edit replaces strength/expiry exactly (can shorten)', () => {
    let rules = addWord(emptyRules(), 'foo', 'hard', null, NOW)
    rules = updateWord(rules, 'foo', { strength: 'soft', expires: NOW + DAY })
    assert.deepEqual(rules.words, [{ text: 'foo', strength: 'soft', expires: NOW + DAY }])
})

test('icon mute: keyed by (user, icon); a new icon is shown, reverting matches again', () => {
    const oldIcon = 'ccfs://con1alice/blob/aaaa'
    const newIcon = 'ccfs://con1alice/blob/bbbb'
    const index = iconMuteIndex(addIcon(emptyRules(), 'con1alice', oldIcon, null, NOW))
    const muted = (user, src) => isIconMuted(index, user, src, NOW)

    assert.equal(muted('con1alice', oldIcon), true)
    // アイコンを変えたら新しい画像は普通に表示される
    assert.equal(muted('con1alice', newIcon), false)
    // 前のアイコンに戻すと登録に一致して再び置き換わる
    assert.equal(muted('con1alice', oldIcon), true)
    // 同じ画像でも別ユーザーには効かない / アイコン無しは対象外
    assert.equal(muted('con1bob', oldIcon), false)
    assert.equal(muted('con1alice', undefined), false)
    // 期限が切れたら効かない(索引は作り直さず、引く時刻で判定する)
    const timed = iconMuteIndex(addIcon(emptyRules(), 'con1alice', oldIcon, NOW + DAY, NOW))
    assert.equal(isIconMuted(timed, 'con1alice', oldIcon, NOW + DAY - 1), true)
    assert.equal(isIconMuted(timed, 'con1alice', oldIcon, NOW + DAY), false)
})

test('icon id: ccfs blob hash is the stable id, otherwise the URL itself', () => {
    assert.equal(iconIdOf('ccfs://con1alice/blob/abc123'), 'ccfs:abc123')
    assert.equal(iconIdOf('ccfs://con1alice@host.example/blob/abc123'), 'ccfs:abc123')
    assert.equal(iconIdOf('ccfs://con1alice/abc123'), 'ccfs:abc123')
    assert.equal(iconIdOf('https://cdn.example/a.png?x=1'), 'https://cdn.example/a.png?x=1')
    const rules = addIcon(emptyRules(), 'con1alice', 'ccfs://con1alice@host.example/blob/abc123', null, NOW)
    assert.equal(isIconMuted(iconMuteIndex(rules), 'con1alice', 'ccfs://con1alice/blob/abc123', NOW), true)
})

test('expires format: minute precision with offset, lossless for seconds/millis', () => {
    const ms = Date.parse('2026-12-09T15:00:00+09:00')
    assert.equal(formatExpires(ms, 540), '2026-12-09T15:00+09:00')
    assert.equal(formatExpires(ms, 0), '2026-12-09T06:00Z')
    assert.equal(formatExpires(ms, -330), '2026-12-09T00:30-05:30')
    assert.equal(formatExpires(ms + 12_000, 540), '2026-12-09T15:00:12+09:00')
    assert.equal(formatExpires(ms + 12_345, 540), '2026-12-09T15:00:12.345+09:00')
    for (const offset of [540, 0, -330, 765]) {
        for (const value of [ms, ms + 12_000, ms + 12_345]) {
            assert.equal(parseExpires(formatExpires(value, offset)), value)
        }
    }
    assert.equal(parseExpires('2026-12-09T15:00+09:00'), ms)
    assert.equal(parseExpires('2026-12-09T06:00:00Z'), ms)
})

test('expires parse rejects impossible dates and malformed strings', () => {
    for (const bad of [
        '',
        'tomorrow',
        '2026-12-09',
        '2026-12-09T15:00',
        '2026-02-31T00:00Z',
        '2026-13-01T00:00Z',
        '2026-12-09T24:00Z',
        '2026-12-09T15:60Z',
        '2026-12-09T15:00:61Z',
        '2026-12-09T15:00+25:00',
        '2026-12-09T15:00+09'
    ]) {
        assert.equal(parseExpires(bad), null, bad)
    }
    // うるう年
    assert.notEqual(parseExpires('2028-02-29T00:00Z'), null)
    assert.equal(parseExpires('2027-02-29T00:00Z'), null)
})

const sampleRules = () => {
    let rules = addWord(emptyRules(), 'example', 'soft', NOW + 7 * DAY, NOW)
    rules = addWord(rules, 'other', 'hard', null, NOW)
    rules = addWord(rules, 'ＭｉｘＥｄ 日本語', 'soft', NOW + 12_345 + DAY, NOW)
    rules = addUser(rules, 'con1alice', 'hard', null, NOW)
    rules = addUser(rules, 'https://mastodon.example/users/bob', 'soft', NOW + 30 * DAY, NOW)
    rules = addIcon(rules, 'con1alice', 'ccfs://con1alice/blob/aaaa', null, NOW)
    return rules
}

test('JSON export is the canonical arakoshi-mute v1 document', () => {
    const doc = JSON.parse(exportRules(sampleRules(), NOW, 540))
    assert.equal(doc.format, 'arakoshi-mute')
    assert.equal(doc.version, 1)
    assert.deepEqual(Object.keys(doc), ['format', 'version', 'words', 'users', 'icons'])
    assert.deepEqual(doc.words[0], { text: 'example', strength: 'soft', expires: '2026-12-09T09:00+09:00' })
    assert.deepEqual(doc.words[1], { text: 'other', strength: 'hard', expires: null })
    assert.deepEqual(doc.users[0], { id: 'con1alice', strength: 'hard', expires: null })
    assert.deepEqual(doc.icons[0], { user: 'con1alice', icon: 'ccfs:aaaa', expires: null })
    // 整形されたJSON
    assert.match(exportRules(emptyRules(), NOW), /\n {2}"format": "arakoshi-mute",\n/)
    // 失効済みは書き出さない(8日後に残るのは無期限の'other'だけ)
    assert.deepEqual(
        JSON.parse(exportRules(sampleRules(), NOW + 8 * DAY, 0)).words.map((w) => w.text),
        ['other']
    )
})

test('JSON export -> import round-trips every registration', () => {
    const rules = sampleRules()
    for (const offset of [540, 0, -480]) {
        const result = importJson(emptyRules(), exportRules(rules, NOW, offset), NOW)
        assert.equal(result.ok, true)
        assert.deepEqual(result.problems, [])
        assert.equal(result.imported, 6)
        assert.deepEqual(result.rules, rules)
    }
})

test('JSON import: whole-document errors change nothing', () => {
    const base = sampleRules()
    const cases = {
        'not-json': '{ nope',
        'not-object': '[1,2,3]',
        'wrong-format': JSON.stringify({ format: 'other', version: 1, words: [], users: [], icons: [] }),
        'unsupported-version': JSON.stringify({ format: 'arakoshi-mute', version: 2, words: [], users: [], icons: [] }),
        'bad-section': JSON.stringify({ format: 'arakoshi-mute', version: 1, words: 'foo', users: [], icons: [] })
    }
    for (const [error, text] of Object.entries(cases)) {
        assert.deepEqual(importJson(base, text, NOW), { ok: false, error }, error)
    }
    assert.deepEqual(importJson(base, '', NOW), { ok: false, error: 'not-json' })
    assert.deepEqual(importJson(base, 'null', NOW), { ok: false, error: 'not-object' })
})

test('JSON import: invalid elements are reported by name, the rest is imported', () => {
    const text = JSON.stringify({
        format: 'arakoshi-mute',
        version: 1,
        words: [
            { text: 'good', strength: 'hard', expires: null },
            { text: 'bad-strength', strength: 'medium', expires: null },
            { text: 'bad-date', strength: 'soft', expires: '2026-02-31T00:00Z' },
            { text: '   ', strength: 'soft', expires: null },
            'not an object',
            { text: 'missing-expires', strength: 'soft' }
        ],
        users: [
            { id: 'con1ok', strength: 'soft', expires: null },
            { id: 'con1bad', strength: 'hard', expires: 12345 },
            { strength: 'hard', expires: null }
        ],
        icons: [
            { user: 'con1ok', icon: 'ccfs://con1ok/blob/zzz', expires: null },
            { user: 'con1ok', expires: null }
        ]
    })
    const result = importJson(emptyRules(), text, NOW)
    assert.equal(result.ok, true)
    assert.deepEqual(
        result.problems.map((p) => [p.section, p.index, p.name, p.reason]),
        [
            ['words', 1, 'bad-strength', 'bad-strength'],
            ['words', 2, 'bad-date', 'bad-expires'],
            ['words', 3, '   ', 'bad-text'],
            ['words', 4, '#5', 'not-object'],
            ['words', 5, 'missing-expires', 'bad-expires'],
            ['users', 1, 'con1bad', 'bad-expires'],
            ['users', 2, '#3', 'bad-id'],
            ['icons', 1, '#2', 'bad-icon']
        ]
    )
    assert.deepEqual(
        result.rules.words.map((w) => w.text),
        ['good']
    )
    assert.deepEqual(
        result.rules.users.map((u) => u.id),
        ['con1ok']
    )
    assert.equal(result.rules.icons.length, 1)
    assert.equal(result.imported, 3)
})

test('JSON import: merges into existing registrations, never replaces them', () => {
    const existing = addWord(addUser(emptyRules(), 'keep', 'hard', null, NOW), 'old', 'hard', null, NOW)
    const text = JSON.stringify({
        format: 'arakoshi-mute',
        version: 1,
        words: [
            { text: 'OLD', strength: 'soft', expires: '2026-12-09T00:00Z' },
            { text: 'new', strength: 'soft', expires: null },
            { text: 'new', strength: 'hard', expires: '2026-12-09T00:00Z' }
        ],
        users: []
    })
    const result = importJson(existing, text, NOW)
    assert.equal(result.ok, true)
    assert.deepEqual(result.rules.users, existing.users)
    assert.deepEqual(result.rules.words, [
        { text: 'old', strength: 'hard', expires: null },
        { text: 'new', strength: 'hard', expires: null }
    ])
})

test('JSON import: already-expired elements are skipped and counted', () => {
    const text = JSON.stringify({
        format: 'arakoshi-mute',
        version: 1,
        words: [
            { text: 'past', strength: 'hard', expires: '2020-01-01T00:00+09:00' },
            { text: 'future', strength: 'hard', expires: '2030-01-01T00:00+09:00' }
        ],
        users: [],
        icons: []
    })
    const result = importJson(emptyRules(), text, NOW)
    assert.equal(result.ok, true)
    assert.equal(result.expired, 1)
    assert.equal(result.imported, 1)
    assert.deepEqual(
        result.rules.words.map((w) => w.text),
        ['future']
    )
})

test('one-line import: one word per line with the chosen strength and expiry', () => {
    const expires = expiresAfter('week', NOW)
    const { rules, imported } = importLines(
        emptyRules(),
        'alpha\r\n  beta  \n\n\ngamma\rAlpha\n   \n',
        'soft',
        expires,
        NOW
    )
    // 空行は数えず、大文字小文字違いの重複は1件にマージする
    assert.equal(imported, 4)
    assert.deepEqual(rules.words, [
        { text: 'alpha', strength: 'soft', expires },
        { text: 'beta', strength: 'soft', expires },
        { text: 'gamma', strength: 'soft', expires }
    ])
    // 既存のhardはsoftで取り込んでもhardのまま
    const existing = addWord(emptyRules(), 'alpha', 'hard', null, NOW)
    assert.deepEqual(importLines(existing, 'alpha', 'soft', expires, NOW).rules.words, [
        { text: 'alpha', strength: 'hard', expires: null }
    ])
    assert.equal(importLines(emptyRules(), '\n \n', 'hard', null, NOW).imported, 0)
})

// Preferenceに保存する形(mutedUsers / mutedWords / mutedIcons)。mutedUsersの文字列は既存の形で、そのまま有効
const stored = (patch = {}) => ({ mutedUsers: [], mutedWords: [], mutedIcons: [], ...patch })

test('Preference shape: a legacy plain mutedUsers string is a hard, no-expiry user mute as-is', () => {
    const rules = rulesFromPreference(stored({ mutedUsers: ['con1a', 'con1b'] }))
    assert.deepEqual(rules.users, [
        { id: 'con1a', strength: 'hard', expires: null },
        { id: 'con1b', strength: 'hard', expires: null }
    ])
    // 移行を挟まずに判定でき、期限が来ても失効しない
    assert.equal(decide(rules, subject(['con1a'], 'hello'), NOW), 'hard')
    assert.equal(decide(rules, subject(['con1a'], 'hello'), NOW + 3650 * DAY), 'hard')
    assert.equal(decide(rules, subject(['con1c'], 'hello'), NOW), 'none')
    // 旧版のPreference(mutedWords / mutedIcons が無い)も読める
    assert.deepEqual(rulesFromPreference({ mutedUsers: ['con1a'] }).words, [])
    assert.deepEqual(rulesFromPreference({}), emptyRules())
})

test('Preference shape: strings and objects mix in mutedUsers', () => {
    const expires = NOW + DAY
    const rules = rulesFromPreference(
        stored({
            mutedUsers: [
                'con1a',
                { id: 'con1b', strength: 'soft', expires },
                { id: 'con1c', strength: 'hard', expires: null }
            ]
        })
    )
    assert.deepEqual(rules.users, [
        { id: 'con1a', strength: 'hard', expires: null },
        { id: 'con1b', strength: 'soft', expires },
        { id: 'con1c', strength: 'hard', expires: null }
    ])
    assert.equal(decide(rules, subject(['con1b'], ''), NOW), 'soft')
    assert.equal(decide(rules, subject(['con1b'], ''), NOW + 2 * DAY), 'none')
})

test('Preference shape: reading and writing back leaves existing mutedUsers entries unchanged', () => {
    const entries = ['con1a', 'con1b']
    assert.deepEqual(preferenceFromRules(rulesFromPreference(stored({ mutedUsers: entries }))).mutedUsers, entries)
    // 別の登録を足しても、既存の文字列は文字列のまま(オブジェクトへ書き換える移行は起きない)
    const added = addWord(
        addUser(rulesFromPreference(stored({ mutedUsers: entries })), 'con1c', 'soft', NOW + DAY, NOW),
        'w',
        'soft',
        null,
        NOW
    )
    assert.deepEqual(preferenceFromRules(added).mutedUsers, [
        'con1a',
        'con1b',
        { id: 'con1c', strength: 'soft', expires: NOW + DAY }
    ])
    // 強さがhardで無期限の新規登録は、既存と同じ文字列で置く
    assert.deepEqual(preferenceFromRules(addUser(emptyRules(), 'con1d', 'hard', null, NOW)).mutedUsers, ['con1d'])
    // 強さか期限を変えたら、その登録だけがオブジェクトになる
    const softened = updateUser(rulesFromPreference(stored({ mutedUsers: entries })), 'con1a', { strength: 'soft' })
    assert.deepEqual(preferenceFromRules(softened).mutedUsers, [
        { id: 'con1a', strength: 'soft', expires: null },
        'con1b'
    ])
    // 解除すると、その文字列の要素が消える
    const removed = removeUser(rulesFromPreference(stored({ mutedUsers: entries })), 'con1a')
    assert.deepEqual(preferenceFromRules(removed).mutedUsers, ['con1b'])
})

test('Preference shape: words and icons round-trip through the stored shape', () => {
    let rules = addWord(emptyRules(), 'Alpha', 'soft', NOW + DAY, NOW)
    rules = addIcon(rules, 'con1a', 'ccfs://con1o/img/abc', null, NOW)
    const pref = preferenceFromRules(rules)
    assert.deepEqual(pref.mutedWords, [{ text: 'Alpha', strength: 'soft', expires: NOW + DAY }])
    assert.deepEqual(pref.mutedIcons, [{ user: 'con1a', icon: iconIdOf('ccfs://con1o/img/abc'), expires: null }])
    // cckvを経由する(JSONになる)ことを想定して、直列化しても同じ
    assert.deepEqual(rulesFromPreference(JSON.parse(JSON.stringify(pref))), rules)
})

test('Preference shape: keeps only well-formed entries from synced data', () => {
    const rules = rulesFromPreference({
        mutedUsers: [
            '',
            '  ',
            7,
            null,
            'con1ok',
            { id: 'u', strength: 'weird', expires: null },
            { id: 'v', strength: 'hard', expires: 10 },
            { id: 'w', strength: 'soft', expires: 'tomorrow' },
            { strength: 'soft', expires: null }
        ],
        mutedWords: [{ text: 'ok', strength: 'soft', expires: null }, { text: '', strength: 'soft', expires: null }, 5],
        mutedIcons: 'nope'
    })
    assert.deepEqual(rules.users, [
        { id: 'con1ok', strength: 'hard', expires: null },
        { id: 'v', strength: 'hard', expires: 10 }
    ])
    assert.deepEqual(rules.words, [{ text: 'ok', strength: 'soft', expires: null }])
    assert.deepEqual(rules.icons, [])
    // 配列でない値は空として扱う
    assert.deepEqual(rulesFromPreference({ mutedUsers: 'con1a', mutedWords: {}, mutedIcons: 3 }), emptyRules())
})

test('Preference shape: duplicates for one user merge (hard wins, later expiry)', () => {
    // 旧版のクライアントが、すでにオブジェクトで登録済みのユーザーを文字列で足した場合など
    const expires = NOW + DAY
    const rules = rulesFromPreference(
        stored({
            mutedUsers: [
                { id: 'con1a', strength: 'soft', expires },
                'con1a',
                { id: 'con1b', strength: 'soft', expires },
                { id: 'con1b', strength: 'soft', expires: NOW + 3 * DAY }
            ],
            mutedWords: [
                { text: 'Foo', strength: 'soft', expires },
                { text: 'foo', strength: 'hard', expires: NOW + 2 * DAY }
            ]
        })
    )
    assert.deepEqual(rules.users, [
        { id: 'con1a', strength: 'hard', expires: null },
        { id: 'con1b', strength: 'soft', expires: NOW + 3 * DAY }
    ])
    assert.deepEqual(rules.words, [{ text: 'Foo', strength: 'hard', expires: NOW + 2 * DAY }])
})

test('Preference shape: expired entries stay readable but stop applying and are dropped by pruneExpired', () => {
    const rules = rulesFromPreference(
        stored({ mutedUsers: ['con1a', { id: 'con1b', strength: 'hard', expires: NOW - 1 }] })
    )
    assert.equal(rules.users.length, 2)
    assert.equal(decide(rules, subject(['con1b'], ''), NOW), 'none')
    assert.deepEqual(preferenceFromRules(pruneExpired(rules, NOW)).mutedUsers, ['con1a'])
})
