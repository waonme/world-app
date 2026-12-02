import { createContext, use, useContext } from 'react'
import { useClient } from '../../contexts/Client'
import type { Message } from '@concrnt/worldlib'

// 起動直後のロード中表示専用のスナップショット(uri → 復元済みMessage)。RealtimeTimelineが
// initialTimelineを描いている間だけ提供し、該当uriがあれば通常経路(getMessage)を使わずにそれを描く。
// ネストしたMessageContainer(リプライ/リルート先)も同じContextを見るので、同梱分は0往復で描ける
export const MessageSnapshotContext = createContext<Map<string, Message<any>> | undefined>(undefined)

interface ResolveProps {
    uri?: string
    source?: string
    hint?: string
    content?: string
}

// 投稿を解決する。静的タイムラインの同梱コンテンツ(content)・起動時スナップショット・通常の取得の順。
// 一覧の行はMessageMuteGateが同じ投稿を先に解決して、ミュートを判定してから描く
export const useResolvedMessage = (props: ResolveProps): Message<any> | null => {
    const { client } = useClient()
    const sourceDomain = props.source ? new URL(props.source).hostname : undefined
    const hint = props.hint ?? sourceDomain
    const snapshot = useContext(MessageSnapshotContext)?.get(props.uri ?? '')
    return props.content ? JSON.parse(props.content) : (snapshot ?? use(client.getMessage<any>(props.uri!, hint)))
}
