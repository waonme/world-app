import type { ReactNode } from 'react'
import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react'
import { AvatarMaskProvider } from '@concrnt/ui'
import { usePersistent } from '../hooks/usePersistent'
import { useClient } from './Client'
import type { ImportJsonResult, MuteDecision, MuteRules, MuteStore, MuteStrength, MuteSubject } from '../lib/mute'
import * as mute from '../lib/mute'

// ミュートの登録は端末内だけに保存する。Preference(usePreferenceはcckvへcommitする)には置かない。
// 判定は lib/mute.ts の純粋関数で、ここは保存・失効・購読の面倒を見るだけ

interface MuteState {
    // 登録(失効したものは直ちに取り除かれる)
    rules: MuteRules
    decide: (subject: MuteSubject) => MuteDecision
    isIconMuted: (user: string, src: string | undefined) => boolean
    addUser: (id: string, strength: MuteStrength, expires: number | null) => void
    addWord: (text: string, strength: MuteStrength, expires: number | null) => void
    addIcon: (user: string, src: string, expires: number | null) => void
    removeUser: (id: string) => void
    removeWord: (text: string) => void
    removeIcon: (user: string, icon: string) => void
    updateUser: (id: string, patch: Partial<Pick<mute.UserMute, 'strength' | 'expires'>>) => void
    updateWord: (text: string, patch: Partial<Pick<mute.WordMute, 'strength' | 'expires'>>) => void
    updateIcon: (user: string, icon: string, expires: number | null) => void
    importJson: (text: string) => ImportJsonResult
    importLines: (text: string, strength: MuteStrength, expires: number | null) => number
    exportJson: () => string
    // 旧Preference.mutedUsers(同期されていたccidの配列)を取り込む。取り込み済みのidは入れ直さない
    importLegacyUsers: (ids: string[]) => void
}

const MuteContext = createContext<MuteState>({
    rules: mute.emptyRules(),
    decide: () => 'none',
    isIconMuted: () => false,
    addUser: () => {},
    addWord: () => {},
    addIcon: () => {},
    removeUser: () => {},
    removeWord: () => {},
    removeIcon: () => {},
    updateUser: () => {},
    updateWord: () => {},
    updateIcon: () => {},
    importJson: () => ({ ok: false, error: 'not-json' }),
    importLines: () => 0,
    exportJson: () => '',
    importLegacyUsers: () => {}
})

// setTimeoutの上限(約24.8日)。1か月の期限はこれを超えるので、上限で区切って打ち直す
const MAX_TIMEOUT = 2 ** 31 - 1

export const MuteProvider = (props: { children: ReactNode }): ReactNode => {
    const { client } = useClient()
    // usePersistentはキーを最初の1回しか読まないので、アカウントが変わったら作り直す
    return (
        <AccountMuteProvider key={client.ccid} ccid={client.ccid}>
            {props.children}
        </AccountMuteProvider>
    )
}

const AccountMuteProvider = (props: { ccid: string; children: ReactNode }): ReactNode => {
    const [stored, setStored] = usePersistent<MuteStore>(mute.muteStorageKey(props.ccid), mute.emptyStore())
    // 保存データが壊れていても使える要素だけを拾う。失効した登録はeffectがすぐ取り除く(下のprune)ので、
    // ここは時刻に依らず、判定は引くときの時刻で行う
    const rules = useMemo(() => mute.sanitizeStore(stored).rules, [stored])

    const update = useCallback(
        (change: (rules: MuteRules, now: number) => MuteRules) => {
            setStored((old) => {
                const now = Date.now()
                const sane = mute.sanitizeStore(old)
                return { ...sane, rules: change(mute.pruneExpired(sane.rules, now), now) }
            })
        },
        [setStored]
    )

    // 失効した登録を保存データからも外す。何も失効していなければ書き換えない
    const prune = useCallback(() => {
        setStored((old) => {
            const sane = mute.sanitizeStore(old)
            const pruned = mute.pruneExpired(sane.rules, Date.now())
            return pruned === sane.rules ? old : { ...sane, rules: pruned }
        })
    }, [setStored])

    // 期限が来たら登録を一覧から外す。タイマーは上限があるので、区切りで起きたらtickを進めてこのeffectを打ち直す。
    // 画面に戻ったとき(バックグラウンド中はタイマーが止まりうる)にも確認する
    const [tick, setTick] = useState(0)
    useEffect(() => {
        prune()
        const next = mute.nextExpiry(rules, Date.now())
        const delay = next === null ? undefined : Math.min(Math.max(next - Date.now(), 0) + 50, MAX_TIMEOUT)
        const timer = delay === undefined ? undefined : setTimeout(() => setTick((n) => n + 1), delay)
        const onVisibility = () => {
            if (document.visibilityState === 'visible') prune()
        }
        document.addEventListener('visibilitychange', onVisibility)
        return () => {
            clearTimeout(timer)
            document.removeEventListener('visibilitychange', onVisibility)
        }
    }, [rules, prune, tick])

    const decide = useCallback((subject: MuteSubject) => mute.decide(rules, subject, Date.now()), [rules])

    const iconIndex = useMemo(() => mute.iconMuteIndex(rules), [rules])
    const isIconMuted = useCallback(
        (user: string, src: string | undefined) => mute.isIconMuted(iconIndex, user, src, Date.now()),
        [iconIndex]
    )

    // Preferenceの読み込みeffectが依存に持てるよう、参照を安定させる
    const importLegacyUsers = useCallback(
        (ids: string[]) => setStored((old) => mute.importLegacyUsers(mute.sanitizeStore(old), ids, Date.now())),
        [setStored]
    )

    const value = useMemo<MuteState>(
        () => ({
            rules,
            decide,
            isIconMuted,
            addUser: (id, strength, expires) => update((r, now) => mute.addUser(r, id, strength, expires, now)),
            addWord: (text, strength, expires) => update((r, now) => mute.addWord(r, text, strength, expires, now)),
            addIcon: (user, src, expires) => update((r, now) => mute.addIcon(r, user, src, expires, now)),
            removeUser: (id) => update((r) => mute.removeUser(r, id)),
            removeWord: (text) => update((r) => mute.removeWord(r, text)),
            removeIcon: (user, icon) => update((r) => mute.removeIcon(r, user, icon)),
            updateUser: (id, patch) => update((r) => mute.updateUser(r, id, patch)),
            updateWord: (text, patch) => update((r) => mute.updateWord(r, text, patch)),
            updateIcon: (user, icon, expires) => update((r) => mute.updateIcon(r, user, icon, { expires })),
            importJson: (text) => {
                const result = mute.importJson(rules, text, Date.now())
                // 文書全体が壊れているときは何も書き換えない
                if (result.ok) update(() => result.rules)
                return result
            },
            importLines: (text, strength, expires) => {
                const result = mute.importLines(rules, text, strength, expires, Date.now())
                update(() => result.rules)
                return result.imported
            },
            exportJson: () => mute.exportRules(rules, Date.now()),
            importLegacyUsers
        }),
        [rules, decide, isIconMuted, update, importLegacyUsers]
    )

    return (
        <MuteContext.Provider value={value}>
            <AvatarMaskProvider mask={isIconMuted}>{props.children}</AvatarMaskProvider>
        </MuteContext.Provider>
    )
}

export const useMute = (): MuteState => useContext(MuteContext)
