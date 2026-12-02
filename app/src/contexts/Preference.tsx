import type { ReactNode } from 'react'
import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef } from 'react'
import { usePersistent } from '../hooks/usePersistent'
import { useClient } from './Client'
import type { Client } from '@concrnt/worldlib'
import { semantics } from '@concrnt/worldlib'
import type { IconMute, StoredUserMute, WordMute } from '../lib/mute'

export const fontSizes = ['small', 'medium', 'large'] as const
export type FontSize = (typeof fontSizes)[number]

// 文字サイズはhtmlのfont-sizeで一括反映する(em/rem指定の文字だけが追従する)
const fontSizePx: Record<FontSize, string> = {
    small: '14px',
    medium: '16px',
    large: '18px'
}

export interface Preference {
    themeName: string
    themeVariant: 'classic' | 'world'
    fontSize: FontSize
    developerMode: boolean
    hapticsEnabled: boolean
    // タブバー・サイドバー・OSアイコンの未読バッジ表示
    unreadBadgeEnabled: boolean
    // プロフィール名 -> リストURIの並び順
    listOrder?: Record<string, string[]>
    // ミュートしたユーザー。ccidの文字列は強さhard・無期限のミュート、強さか期限を持つものはオブジェクト
    mutedUsers: StoredUserMute[]
    // ミュートしたワード・アイコン(contexts/Mute.tsxが読み書きする。形はlib/mute.tsにある)
    mutedWords: WordMute[]
    mutedIcons: IconMute[]
}

// 設定ドキュメントをcckvへ書く
const commitSettings = (client: Client, preference: Preference): void => {
    const document = {
        kind: 'record' as const,
        key: semantics.settings(client.ccid),
        author: client.ccid,
        schema: 'https://schemas.concrnt.net/utils/settings',
        value: preference,
        createdAt: new Date(),
        policy: {
            entries: [
                {
                    url: 'https://policy.concrnt.world/private.json'
                }
            ]
        }
    }

    client.api.commit(document).catch((e) => {
        console.error('Failed to save settings to cckv', e)
    })
}

export const defaultPreference: Preference = {
    themeName: 'blue',
    themeVariant: 'classic',
    fontSize: 'medium',
    developerMode: false,
    hapticsEnabled: true,
    unreadBadgeEnabled: true,
    listOrder: {},
    mutedUsers: [],
    mutedWords: [],
    mutedIcons: []
}

interface PreferenceState {
    preference: Preference
    setPreference: (preference: Preference) => void
    // 複数の項目を、その時点の最新の設定に対して1回のcommitでまとめて書く
    update: (change: (old: Preference) => Partial<Preference>) => void
    reset: () => void
}

const PreferenceContext = createContext<PreferenceState>({
    preference: defaultPreference,
    setPreference: () => {},
    update: () => {},
    reset: () => {}
})

interface PreferenceProviderProps {
    children: ReactNode
}

export const PreferenceProvider = (props: PreferenceProviderProps): ReactNode => {
    const { client } = useClient()
    const [pref, setPref] = usePersistent<Preference>(`preference`, defaultPreference)

    // 別端末での設定変更を取り込む同期チャンネル。localStorageが真のソースで即時表示は
    // 既に効いているため、cckvはno-cacheで読み、起動時とアプリ復帰時に取り込む
    useEffect(() => {
        if (!client || !client.api || client.isGuest) return

        let lastLoaded = 0
        const load = () => {
            if (Date.now() - lastLoaded < 30_000) return
            lastLoaded = Date.now()
            if (localStorage.getItem('noloadsettings')) {
                localStorage.removeItem('noloadsettings')
                return
            }

            client.api
                .getDocument<Preference>(semantics.settings(client.ccid), undefined, { cache: 'no-cache' })
                .then((doc) => {
                    if (!doc) return
                    const data = doc.value
                    if (!data) return
                    const { customThemes: _legacyCustomThemes, ...settings } = data as Preference & {
                        customThemes?: unknown
                    }
                    setPref((old) => ({
                        ...old,
                        ...settings
                    }))
                })
                .catch((e: any) => {
                    console.error('Failed to load settings from cckv', e)
                })
        }
        load()

        const onVisibilityChange = () => {
            if (document.visibilityState === 'visible') load()
        }
        document.addEventListener('visibilitychange', onVisibilityChange)
        return () => {
            document.removeEventListener('visibilitychange', onVisibilityChange)
        }
    }, [client, setPref])

    useLayoutEffect(() => {
        document.documentElement.style.fontSize = fontSizePx[pref.fontSize] ?? fontSizePx.medium
    }, [pref.fontSize])

    // awaitのあとのミュート登録のように、描画から遅れて呼ばれる書き込みが古い設定を書き戻さないよう、最新の設定をrefで持つ。
    // 同じ描画の間に続けて呼んでも、前の変更の上に重なる
    const latest = useRef(pref)
    useLayoutEffect(() => {
        latest.current = pref
    }, [pref])

    const update = useCallback(
        (change: (old: Preference) => Partial<Preference>) => {
            const next = { ...latest.current, ...change(latest.current) }
            latest.current = next
            setPref(next)
            commitSettings(client, next)
        },
        [client, setPref]
    )

    const reset = useCallback(() => {
        setPref({ ...defaultPreference })
    }, [setPref])

    const value = useMemo(() => {
        return {
            preference: pref,
            setPreference: setPref,
            update,
            reset
        }
    }, [pref, setPref, update, reset])

    return <PreferenceContext.Provider value={value}>{props.children}</PreferenceContext.Provider>
}

export function usePreference<K extends keyof Preference>(
    key: K,
    silent: boolean = false
): [value: Preference[K], set: (value: Preference[K] | ((old: Preference[K]) => Preference[K])) => void] {
    const { client } = useClient()
    const { preference, setPreference } = useContext(PreferenceContext)

    const set = useCallback(
        (value: Preference[K] | ((old: Preference[K]) => Preference[K])) => {
            if (typeof value === 'function') {
                // oxlint-disable-next-line react/immutability
                preference[key] = value(preference[key])
            } else {
                preference[key] = value
            }

            if (silent) {
                setPreference(preference)
            } else {
                setPreference({ ...preference })
            }

            commitSettings(client, preference)
        },
        [client, preference, setPreference, key, silent]
    )

    const value = preference[key] ?? defaultPreference[key]

    return [value, set]
}

// 複数の設定を1回のcommitでまとめて書く。ミュートのimportのように、1つの操作が複数の項目に及ぶときに使う。
// changeは最新の設定を受けて変更分を返す。返す関数は描画をまたいで変わらない
export const useUpdatePreference = (): PreferenceState['update'] => useContext(PreferenceContext).update

export const useResetPreference = () => {
    const { reset } = useContext(PreferenceContext)
    return reset
}
