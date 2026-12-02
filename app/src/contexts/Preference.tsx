import type { ReactNode } from 'react'
import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef } from 'react'
import { usePersistent } from '../hooks/usePersistent'
import { useClient } from './Client'
import { useMute } from './Mute'
import type { Client } from '@concrnt/worldlib'
import { semantics } from '@concrnt/worldlib'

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
}

// 過去のバージョンが保存・同期していたフィールド。ミュートは端末内だけに置く(contexts/Mute.tsx)ようになり、
// mutedUsersはここから取り込んで取り除く。cckvへは決して書き戻さない
interface LegacyPreference {
    mutedUsers?: unknown
}

const withoutLegacy = <T extends object>(pref: T & LegacyPreference): T => {
    const { mutedUsers: _mutedUsers, ...rest } = pref
    return rest as T
}

// 設定ドキュメントをcckvへ書く。ミュートの登録を設定に混ぜて公開しないよう、旧mutedUsersが残っていても落とす
const commitSettings = (client: Client, value: Preference & LegacyPreference): Promise<unknown> =>
    client.api.commit({
        kind: 'record' as const,
        key: semantics.settings(client.ccid),
        author: client.ccid,
        schema: 'https://schemas.concrnt.net/utils/settings',
        value: withoutLegacy(value),
        createdAt: new Date(),
        policy: {
            entries: [
                {
                    url: 'https://policy.concrnt.world/private.json'
                }
            ]
        }
    })

export const defaultPreference: Preference = {
    themeName: 'blue',
    themeVariant: 'classic',
    fontSize: 'medium',
    developerMode: false,
    hapticsEnabled: true,
    unreadBadgeEnabled: true,
    listOrder: {}
}

interface PreferenceState {
    preference: Preference
    setPreference: (preference: Preference) => void
    reset: () => void
}

const PreferenceContext = createContext<PreferenceState>({
    preference: defaultPreference,
    setPreference: () => {},
    reset: () => {}
})

interface PreferenceProviderProps {
    children: ReactNode
}

export const PreferenceProvider = (props: PreferenceProviderProps): ReactNode => {
    const { client } = useClient()
    const [pref, setPref] = usePersistent<Preference & LegacyPreference>(`preference`, defaultPreference)
    const { importLegacyUsers } = useMute()
    // 読み込みeffectが再実行されないよう、最新の関数をrefで読む
    const importLegacyUsersRef = useRef(importLegacyUsers)
    useEffect(() => {
        importLegacyUsersRef.current = importLegacyUsers
    }, [importLegacyUsers])

    // この端末に残っている旧mutedUsersをミュートへ移し、設定からは取り除く(描画前に済ませ、一瞬も見えないようにする)
    useLayoutEffect(() => {
        if (pref.mutedUsers === undefined) return
        if (Array.isArray(pref.mutedUsers)) importLegacyUsers(pref.mutedUsers)
        setPref((old) => withoutLegacy(old))
    }, [pref.mutedUsers, importLegacyUsers, setPref])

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
                    const {
                        customThemes: _legacyCustomThemes,
                        mutedUsers: legacyMutedUsers,
                        ...settings
                    } = data as Preference & LegacyPreference & { customThemes?: unknown }
                    if (legacyMutedUsers !== undefined) {
                        // 同期されていた旧mutedUsersを端末内のミュートへ移し、公開されている分もcckvから取り除く
                        if (Array.isArray(legacyMutedUsers)) importLegacyUsersRef.current(legacyMutedUsers)
                        void commitSettings(client, data).catch((e) => {
                            console.error('Failed to remove muted users from cckv settings', e)
                        })
                    }
                    setPref((old) => ({
                        ...withoutLegacy(old),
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

    const reset = useCallback(() => {
        setPref({ ...defaultPreference })
    }, [setPref])

    const value = useMemo(() => {
        return {
            preference: pref,
            setPreference: setPref,
            reset
        }
    }, [pref, setPref, reset])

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

            commitSettings(client, preference).catch((e) => {
                console.error('Failed to save settings to cckv', e)
            })
        },
        [client, preference, setPreference, key, silent]
    )

    const value = preference[key] ?? defaultPreference[key]

    return [value, set]
}

export const useResetPreference = () => {
    const { reset } = useContext(PreferenceContext)
    return reset
}
