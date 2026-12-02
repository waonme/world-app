import type { ReactNode } from 'react'
import { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react'
import { AvatarMaskProvider } from '@concrnt/ui'
import { usePreference, useUpdatePreference } from './Preference'
import type { ImportJsonResult, MuteDecision, MuteRules, MuteStrength, MuteSubject } from '../lib/mute'
import * as mute from '../lib/mute'

// ミュートの登録はPreference(mutedUsers / mutedWords / mutedIcons)に置く。ほかの設定と同じく、
// 変更はcckvへcommitされ、本人の別端末へ同期される。
// 判定と保存の形は lib/mute.ts の純粋関数で、ここはPreferenceとの読み書き・失効・購読の面倒を見るだけ

interface MuteState {
    // 登録(失効したものは含まない)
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
    exportJson: () => ''
})

// setTimeoutの上限(約24.8日)。1か月の期限はこれを超えるので、上限で区切って打ち直す
const MAX_TIMEOUT = 2 ** 31 - 1

export const MuteProvider = (props: { children: ReactNode }): ReactNode => {
    const [mutedUsers] = usePreference('mutedUsers')
    const [mutedWords] = usePreference('mutedWords')
    const [mutedIcons] = usePreference('mutedIcons')
    const updatePreference = useUpdatePreference()

    // 保存されている登録のうち、使える要素(失効したものも含む)
    const stored = useMemo(
        () => mute.rulesFromPreference({ mutedUsers, mutedWords, mutedIcons }),
        [mutedUsers, mutedWords, mutedIcons]
    )
    // 失効は読むときに外す。失効だけを理由にPreferenceへ書き戻さない(書き戻すとユーザー操作なしに設定全体を
    // cckvへcommitすることになり、同期前の古い設定で別端末の変更を上書きしうる)。保存データからは、
    // 次にユーザーが登録を変えたとき(下のupdate)に一緒に消える。判定は引くときの時刻で行う
    const [clock, setClock] = useState(() => Date.now())
    const rules = useMemo(() => mute.pruneExpired(stored, clock), [stored, clock])

    const update = useCallback(
        (change: (rules: MuteRules, now: number) => MuteRules) => {
            updatePreference((old) => {
                const now = Date.now()
                const current = mute.pruneExpired(mute.rulesFromPreference(old), now)
                return mute.preferenceFromRules(change(current, now))
            })
        },
        [updatePreference]
    )

    // 期限が来たら登録を一覧から外す。タイマーには上限があるので、区切りで起きたらclockを進めてこのeffectを打ち直す。
    // 画面に戻ったとき(バックグラウンド中はタイマーが止まりうる)にも確認する
    useEffect(() => {
        const next = mute.nextExpiry(rules, Date.now())
        const delay = next === null ? undefined : Math.min(Math.max(next - Date.now(), 0) + 50, MAX_TIMEOUT)
        const timer = delay === undefined ? undefined : setTimeout(() => setClock(Date.now()), delay)
        const onVisibility = () => {
            if (document.visibilityState === 'visible') setClock(Date.now())
        }
        document.addEventListener('visibilitychange', onVisibility)
        return () => {
            clearTimeout(timer)
            document.removeEventListener('visibilitychange', onVisibility)
        }
    }, [rules, clock])

    const decide = useCallback((subject: MuteSubject) => mute.decide(rules, subject, Date.now()), [rules])

    const iconIndex = useMemo(() => mute.iconMuteIndex(rules), [rules])
    const isIconMuted = useCallback(
        (user: string, src: string | undefined) => mute.isIconMuted(iconIndex, user, src, Date.now()),
        [iconIndex]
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
                if (result.imported > 0) update(() => result.rules)
                return result.imported
            },
            exportJson: () => mute.exportRules(rules, Date.now())
        }),
        [rules, decide, isIconMuted, update]
    )

    return (
        <MuteContext.Provider value={value}>
            <AvatarMaskProvider mask={isIconMuted}>{props.children}</AvatarMaskProvider>
        </MuteContext.Provider>
    )
}

export const useMute = (): MuteState => useContext(MuteContext)
