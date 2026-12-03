import type { ApNoteSchema, AtprotoRecordSchema, Client, Message, RerouteMessageSchema } from '@concrnt/worldlib'
import { Schemas } from '@concrnt/worldlib'
import { resolveApObject } from '../utils/activitypub'
import type { BskyPostView } from '../utils/bluesky'
import { resolveBskyPost } from '../utils/bluesky'
import type { MuteSubject } from './mute'
import { withSharers } from './mute'

// 一覧に並ぶ投稿から、ミュート判定に使う最小限の情報(投稿者の識別子と本文)を取り出す。
// 判定そのものは lib/mute.ts の decide。ここは「何を突き合わせるか」だけを決める。
// 投稿者はユーザーミュートと、本文は単語ミュートと突き合わせる(表示名・プロフィール文・メディアのaltは見ない)

// 同期で決まるものはそのまま、リモートの取得が要るものはPromiseで返す
export type SubjectSource = MuteSubject | Promise<MuteSubject>

// 取得に失敗して、本文や元の投稿者が分からないまま作った判定情報。キャッシュには短い間しか残さない
const incomplete = new WeakSet<MuteSubject>()
const partial = (subject: MuteSubject): MuteSubject => {
    incomplete.add(subject)
    return subject
}

const bodyOf = (message: Message<any>): string[] => {
    const body = (message.value as { body?: unknown } | undefined)?.body
    return typeof body === 'string' && body !== '' ? [body] : []
}

// ブリッジ経由のAP/Blueskyは、authorがサービスアカウントなので元のアクター(AP: actor URL / Bluesky: DID)で識別する。
// sharedByはリポストした人のDID。リポストは元投稿そのものが行に出るので、投稿者に加えてリポストした人も対象にする
export const bskyPostSubject = (post: BskyPostView, sharedBy?: string): MuteSubject =>
    withSharers({ authors: [post.author.did], texts: post.record.text ? [post.record.text] : [] }, [sharedBy])

const bskyDidOf = (atUri: string): string[] => {
    const did = /^at:\/\/([^/]+)/.exec(atUri)?.[1]
    return did ? [did] : []
}

// sharedByはブーストした人のactor URL。ブーストは元投稿そのものが行に出るので、投稿者に加えてブーストした人も対象にする
export const apSubject = (
    client: Client,
    noteURL: string,
    actorURL?: string,
    sharedBy?: string
): Promise<MuteSubject> =>
    resolveApObject(client, noteURL)
        .then((note): MuteSubject => {
            const actor = actorURL || note?.attributedTo
            return withSharers({ authors: actor ? [actor] : [], texts: note ? [note.getPlainText()] : [] }, [sharedBy])
        })
        // 取得に失敗した投稿は本文が分からないだけで、投稿者(分かれば)とブーストした人での判定は効かせる
        .catch(() => partial(withSharers({ authors: actorURL ? [actorURL] : [], texts: [] }, [sharedBy])))

const bskySubject = (client: Client, atUri: string): Promise<MuteSubject> =>
    resolveBskyPost(client, atUri)
        .then((post): MuteSubject => (post ? bskyPostSubject(post) : partial({ authors: bskyDidOf(atUri), texts: [] })))
        .catch(() => partial({ authors: bskyDidOf(atUri), texts: [] }))

// 投稿者として登録・照合する識別子。ブリッジ経由はサービスアカウントではなく元のアクターになる
export const muteUserIdOf = (message: Message<any>): string | undefined => {
    switch (message.schema) {
        case Schemas.apNote:
            return (message.value as ApNoteSchema).actorURL || undefined
        case Schemas.atprotoRecord:
            return bskyDidOf((message.value as AtprotoRecordSchema).atUri)[0]
        default:
            return message.author
    }
}

// 投稿者のauthorと本文だけで決まる、取得を伴わない判定情報
export const syncSubject = (message: Message<any>): MuteSubject => ({
    authors: [message.author],
    texts: bodyOf(message)
})

const MAX_DEPTH = 2

const resolveSubject = (client: Client, message: Message<any>, depth: number): SubjectSource => {
    switch (message.schema) {
        case Schemas.rerouteMessage: {
            const value = message.value as RerouteMessageSchema
            // リルートは元投稿そのものが行に出る(リルートのコメントは描かれない)ので、
            // リルートした人に加えて元投稿の投稿者と本文も対象にする
            if (depth >= MAX_DEPTH) return syncSubject(message)
            return client
                .getMessage<any>(value.targetURI, message.authorUser?.domain ?? message.hint)
                .then(async (target): Promise<MuteSubject> => {
                    if (!target) return partial(syncSubject(message))
                    const original = await resolveSubject(client, target, depth + 1)
                    const own = syncSubject(message)
                    const subject = {
                        authors: [...own.authors, ...original.authors],
                        texts: [...own.texts, ...original.texts]
                    }
                    return incomplete.has(original) ? partial(subject) : subject
                })
                .catch(() => partial(syncSubject(message)))
        }
        case Schemas.apNote: {
            const value = message.value as ApNoteSchema
            return apSubject(client, value.noteURL, value.actorURL)
        }
        case Schemas.atprotoRecord:
            return bskySubject(client, (message.value as AtprotoRecordSchema).atUri)
        default:
            return syncSubject(message)
    }
}

// React.use()に渡すPromiseは再レンダーをまたいで同一でなければならない(毎回作ると再サスペンドが止まらない)ので、
// キーごとに固定する。投稿は書き換えられないのでuriをキーにでき、いいね等で投稿が取り直されても求め直さない。
// 取得に失敗した(incomplete)結果だけは短い間で捨て、次の描画で取り直す
const subjectCache = new Map<string, { source: Promise<MuteSubject>; until: number }>()
const SUBJECT_CACHE_LIMIT = 500
const FAILURE_RETRY_MS = 10_000

export const keyedSubject = (key: string, create: () => SubjectSource): SubjectSource => {
    const cached = subjectCache.get(key)
    if (cached && cached.until > Date.now()) return cached.source
    const created = create()
    // 同期で決まるものは保持しない(いつでも作り直せる)
    if (!(created instanceof Promise)) return created
    const entry = { source: created, until: Infinity }
    void created.then((value) => {
        // use()が同期的に読めるよう、解決後の状態を付けておく(CachedPromiseと同じ)
        void Object.assign(created, { status: 'fulfilled', value })
        if (incomplete.has(value)) entry.until = Date.now() + FAILURE_RETRY_MS
    })
    subjectCache.delete(key)
    subjectCache.set(key, entry)
    // 古いものから捨てて上限を保つ
    if (subjectCache.size > SUBJECT_CACHE_LIMIT) subjectCache.delete(subjectCache.keys().next().value as string)
    return created
}

export const messageSubject = (client: Client, message: Message<any>): SubjectSource =>
    keyedSubject(`msg:${message.uri}`, () => resolveSubject(client, message, 0))
