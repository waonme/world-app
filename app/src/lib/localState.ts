import { MUTE_STORAGE_PREFIX } from './mute'

// アカウント切替・追加・ログアウトでlocalStorageを初期化する。設定類はPreferenceがcckvから再構築するが、
// ミュートの登録はこの端末にしか無く復元できないので、ここで消さずに残す
export const clearLocalStorage = (): void => {
    const kept: Array<[string, string]> = []
    for (let i = 0; i < localStorage.length; i++) {
        const key = localStorage.key(i)
        const value = key?.startsWith(MUTE_STORAGE_PREFIX) ? localStorage.getItem(key) : null
        if (key && value !== null) kept.push([key, value])
    }
    localStorage.clear()
    for (const [key, value] of kept) localStorage.setItem(key, value)
}
